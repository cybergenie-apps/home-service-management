"use client";
import { useEffect,useRef,useState,type FormEvent } from "react";
import type { AppRecord } from "@/lib/model";
import { Failure,Money,messageOf,requestJson } from "./ui";

type CreditDetail={credits:{id:string;available:number;notes:string}[];applied:{id:string;amount:number}[]};
export function HomeCredit({record,onSave}:{record:AppRecord;onSave:(row:AppRecord)=>Promise<void>}) {
  const [data,setData]=useState<CreditDetail>();
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [reverse,setReverse]=useState("");
  const requestKey=useRef<string|null>(null);
  const route="invoice/credit?id="+record.id;
  useEffect(()=>{
    let active=true;
    requestJson<CreditDetail>(route).then(result=>{if(active)setData(result);}).catch(error=>{if(active)setError(messageOf(error));});
    return ()=>{active=false;};
  },[route,record.version]);

  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();setBusy(true);setError("");
    const form=new FormData(event.currentTarget);
    try {
      const result=await requestJson<AppRecord>("invoice/credit",{
        id:record.id,request:requestKey.current??=crypto.randomUUID(),reference:reverse||form.get("credit"),action:reverse?"reverse":"apply",
        amount:form.get("amount")||"0",reason:form.get("reason")||"",
      });
      requestKey.current=null;setReverse("");await onSave(result);
    }catch(error){setError(messageOf(error));}finally{setBusy(false);}
  }
  return <section className="pad-divider panel-gap">
    <h3>Customer credit</h3><p>Overpayments recorded on another invoice are available here.</p>
    {error?<Failure>{error}</Failure>:null}
    {data?.applied.map(row=><div className="feed-item" key={row.id}>
      <span>{Money(row.amount)} applied</span><button type="button" className="button subtle small" onClick={()=>setReverse(row.id)}>Reverse</button>
    </div>)}
    {reverse?<form className="form-grid panel-gap" onSubmit={submit}>
      <label className="field"><span>Reversal reason</span><input name="reason" required minLength={2} maxLength={400}/></label>
      <button className="button subtle" disabled={busy}>Reverse credit</button>
    </form>:data?.credits.length&&["open","overdue"].includes(record.status)?<form className="form-grid panel-gap" onSubmit={submit}>
      <label className="field"><span>Available credit</span><select name="credit" required>
        {data.credits.map(row=><option key={row.id} value={row.id}>{Money(row.available)} · {row.notes}</option>)}
      </select></label>
      <label className="field"><span>Amount to apply</span><input name="amount" inputMode="decimal" required/></label>
      <button className="button primary" disabled={busy}>Apply credit</button>
    </form>:<p className="muted">No additional credit to apply to this invoice.</p>}
  </section>;
}
