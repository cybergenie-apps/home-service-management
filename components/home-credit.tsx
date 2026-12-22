"use client";
import { useEffect,useRef,useState,type FormEvent } from "react";
import type { AppRecord } from "@/lib/model";
import { Failure,Money,messageOf,requestJson } from "./ui";

type CreditDetail={credits:{id:string;available:number;notes:string}[];applied:{id:string;amount:number}[]};
export function HomeCredit({record,actor,onSave}:{record:AppRecord;actor:string;onSave:(row:AppRecord)=>Promise<void>}) {
  const [data,setData]=useState<CreditDetail>();
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [reverse,setReverse]=useState("");
  const requestKey=useRef<string|null>(null);
  const [pending,setPending]=useState<{request:string;reference:string;amount:string}|null>(null);
  const storage="home-service:credit:"+actor+":"+record.id;
  const route="invoice/credit?id="+record.id;
  useEffect(()=>{
    let active=true;
    requestJson<CreditDetail>(route).then(result=>{
      if(!active)return;
      try{
        const raw=sessionStorage.getItem(storage);
        if(raw){
          const prior=JSON.parse(raw) as {request:string;reference:string;amount:string};
          if(result.applied.some(entry=>entry.id===prior.request)){sessionStorage.removeItem(storage);setPending(null);requestKey.current=null;}
          else {setPending(prior);requestKey.current=prior.request;}
        }
      }catch{}
      setData(result);
    }).catch(error=>{if(active)setError(messageOf(error));});
    return ()=>{active=false;};
  },[route,record.version,storage]);

  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();setBusy(true);setError("");
    const form=new FormData(event.currentTarget);
    try {
      const reference=String(reverse||form.get("credit")),amount=String(form.get("amount")||"0");
      const request=reverse?crypto.randomUUID():(requestKey.current??=crypto.randomUUID());
      if(!reverse)try{sessionStorage.setItem(storage,JSON.stringify({request,reference,amount}));}catch{}
      const result=await requestJson<AppRecord>("invoice/credit",{id:record.id,request,reference,action:reverse?"reverse":"apply",
        amount,reason:form.get("reason")||""});
      if(!reverse){try{sessionStorage.removeItem(storage);}catch{}requestKey.current=null;setPending(null);}
      setReverse("");await onSave(result);
    }catch(error){setError(messageOf(error));}finally{setBusy(false);}
  }
  return <section className="pad-divider panel-gap">
    <h3>Customer credit</h3><p>Overpayments recorded on another invoice are available here.</p>
    {error?<Failure>{error}</Failure>:null}
    {pending?<p className="notice">Retry the previous credit attempt with its original details.</p>:null}
    {data?.applied.map(row=><div className="feed-item" key={row.id}>
      <span>{Money(row.amount)} applied</span><button type="button" className="button subtle small" onClick={()=>setReverse(row.id)}>Reverse</button>
    </div>)}
    {reverse?<form className="form-grid panel-gap" onSubmit={submit}>
      <label className="field"><span>Reversal reason</span><input name="reason" required minLength={2} maxLength={400}/></label>
      <button className="button subtle" disabled={busy}>Reverse credit</button>
    </form>:data?.credits.length&&["open","overdue"].includes(record.status)?<form className="form-grid panel-gap" onSubmit={submit}>
      <label className="field"><span>Available credit</span><select name="credit" required defaultValue={pending?.reference}>
        {data.credits.map(row=><option key={row.id} value={row.id}>{Money(row.available)} · {row.notes}</option>)}
      </select></label>
      <label className="field"><span>Amount to apply</span><input name="amount" defaultValue={pending?.amount} inputMode="decimal" required/></label>
      <button className="button primary" disabled={busy}>Apply credit</button>
    </form>:<p className="muted">No additional credit to apply to this invoice.</p>}
  </section>;
}
