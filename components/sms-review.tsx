"use client";

import { useEffect,useState,type FormEvent } from "react";
import type { AppRecord } from "@/lib/model";
import { stringValue } from "@/lib/model";
import { e164 } from "@/lib/validation";
import { Failure,messageOf,requestJson } from "./ui";

type Reply={provider_sid:string;phone:string;subject:string;body:string;received_at:string};
export function SmsReview({records}:{records:AppRecord[]}) {
  const [replies,setReplies]=useState<Reply[]>([]);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  useEffect(()=>{
    let active=true;
    requestJson<Reply[]>("sms/review").then(rows=>{if(active)setReplies(rows);})
      .catch(error=>{if(active)setError(messageOf(error));});
    return ()=>{active=false;};
  },[]);
  async function resolve(reply:Reply,record?:FormDataEntryValue|null) {
    setBusy(true);setError("");
    try {
      await requestJson("sms/review",{sid:reply.provider_sid,record});
      setReplies(rows=>rows.filter(row=>row.provider_sid!==reply.provider_sid));
    } catch(error){setError(messageOf(error));}finally{setBusy(false);}
  }
  if(!replies.length&&!error)return null;
  return <section className="panel pad panel-gap">
    <h2>Text replies requiring review</h2>
    <p>Verify the sender and choose the correct customer record before attaching a reply.</p>
    {error?<Failure>{error}</Failure>:null}
    {replies.map(reply=>{
      const contacts=records.filter(row=>row.kind==="customer"&&row.status==="active"&&e164(stringValue(row.data.phone))===reply.phone);
      const choices=records.filter(row=>contacts.some(customer=>customer.id===row.customer_id)&&["request","estimate","job","invoice","plan","project"].includes(row.kind));
      return <form className="pad-divider" key={reply.provider_sid} onSubmit={(event:FormEvent<HTMLFormElement>)=>{event.preventDefault();void resolve(reply,new FormData(event.currentTarget).get("record"));}}>
        <strong>{reply.subject} · {reply.phone}</strong>
        <p>{reply.body}</p>
        <label className="field"><span>Verified related record</span><select name="record" required defaultValue="">
          <option value="">Choose a record</option>
          {choices.map(row=><option key={row.id} value={row.id}>{row.title} · {contacts.find(customer=>customer.id===row.customer_id)?.title}</option>)}
        </select></label>
        <div className="actions"><button className="button subtle" disabled={busy||!choices.length}>Attach reply</button>
          <button className="button subtle" type="button" disabled={busy} onClick={()=>void resolve(reply)}>Mark reviewed without attaching</button></div>
      </form>;
    })}
  </section>;
}
