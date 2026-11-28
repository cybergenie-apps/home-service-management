"use client";

import { useEffect,useState } from "react";
import type { JobHistory } from "@/lib/job-history";
import type { AppRecord } from "@/lib/model";
import { displayDate,Failure,messageOf,Money,requestJson,Status } from "./ui";

export function JobCustomerHistory({record,zone,onOpen,field}:{record:AppRecord;zone:string;onOpen:(row:AppRecord)=>void;field:boolean}) {
  const [history,setHistory]=useState<JobHistory>();
  const [page,setPage]=useState(1);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const path="jobs/history?id="+record.id+"&page=";
  useEffect(()=>{
    let current=true;
    requestJson<JobHistory>(path+"1").then(value=>{if(current){setHistory(value);setPage(1);}})
      .catch(error=>{if(current)setError(messageOf(error));});
    return ()=>{current=false;};
  },[path,record.version]);
  async function loadMore() {
    setBusy(true);setError("");
    try {
      const next=await requestJson<JobHistory>(path+(page+1));
      setHistory(current=>({...next,rows:[...(current?.rows??[]),...next.rows]}));
      setPage(page+1);
    }catch(error){setError(messageOf(error));}finally{setBusy(false);}
  }
  async function open(id:string) {
    try {onOpen(await requestJson<AppRecord>("jobs/history-record?id="+id));}
    catch(error){setError(messageOf(error));}
  }
  const summary=history?.summary;
  return <section className="panel-gap pad-divider">
    <h3>{field?"Prior work at this site":"Customer work and payment history"}</h3>
    <p className="muted">Current visit · {record.title}{record.starts_at?" · "+displayDate(record.starts_at,zone):""}</p>
    {summary?<dl className="read-grid">
      <div><dt>Completed visits</dt><dd>{summary.visits}</dd></div>
      <div><dt>Lifetime invoiced</dt><dd>{Money(summary.invoiced)}</dd></div>
      <div><dt>Payments received</dt><dd>{Money(summary.received)}</dd></div>
      <div><dt>Refunds</dt><dd>{Money(summary.refunded)}</dd></div>
      <div><dt>Net collected</dt><dd>{Money(summary.received-summary.refunded)}</dd></div>
    </dl>:null}
    {error?<Failure>{error}</Failure>:null}
    {history?<><ul className="payment-list">{history.rows.map(row=><li key={row.key}>
      <div><strong>{row.title}</strong><small>{row.type} · {displayDate(row.date,zone)}{typeof row.amount==="number"?" · "+Money(row.amount):""}
        {row.refunded?" · "+Money(row.refunded)+" refunded":""}</small>
        {row.completion?<small>{row.completion}</small>:null}
      </div>
      <Status value={row.status}/>
      {row.id?<button type="button" className="button subtle small" onClick={()=>void open(row.id!)}>Open {row.type.toLowerCase()}</button>:null}
    </li>)}</ul>
    {!history.rows.length?<p className="muted">No prior history is available for this visit.</p>:null}
    {history.more?<button type="button" className="button subtle" disabled={busy} onClick={()=>void loadMore()}>Load earlier records</button>:null}
    </>:!error?<p role="status">Loading visit history…</p>:null}
  </section>;
}
