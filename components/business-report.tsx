"use client";

import { useState,type FormEvent } from "react";
import type { AppRecord } from "@/lib/model";
import { csvCell } from "@/lib/csv";
import { Failure,Money,messageOf,requestJson,Status } from "./ui";

type Report={
  metrics:{label:string;value:number;money?:boolean}[];
  rows:{id:string;title:string;group:string;date:string;status:string;count:number|null;capacity:number|null;value:number;cash:number}[];
  scopeLimited:boolean;reportCash:boolean;
};

export function BusinessReport({records,zone,onOpen}:{records:AppRecord[];zone:string;onOpen:(row:AppRecord)=>void}) {
  const [today]=useState(()=>new Intl.DateTimeFormat("sv-SE",{timeZone:zone,dateStyle:"short"}).format(new Date()));
  const [report,setReport]=useState<Report>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const byId=new Map(records.map(row=>[row.id,row]));
  async function run(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();setError("");setBusy(true);
    try {
      const params=new URLSearchParams(Array.from(new FormData(event.currentTarget),([key,value])=>[key,String(value)]));
      setReport(await requestJson<Report>("business-report?"+params));
    }catch(error){setError(messageOf(error));}finally{setBusy(false);}
  }
  function download() {
    if(!report)return;
    const header=["Title","Group","Date","Status","Quantity","Capacity","Value in cents",...(report.reportCash?["Net receipts in cents"]:[])];
    const rows=report.rows.map(row=>[row.title,row.group,row.date,row.status,row.count,row.capacity,row.value,...(report.reportCash?[row.cash]:[])]);
    const csv=[header,...rows].map(row=>row.map(csvCell).join(",")).join("\r\n");
    const name=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
    const link=document.createElement("a");link.href=name;link.download="business-report.csv";link.click();
    setTimeout(()=>URL.revokeObjectURL(name),1000);
  }
  return <>
    <div className="view-heading"><div><h1>Work and cash today</h1><p>Scheduled work, invoice balances and receipts for the selected dates.</p></div></div>
    <section className="panel feed-panel">
      <form onSubmit={run} className="form-grid">
        <label className="field"><span>From</span><input name="from" type="date" required defaultValue={today}/></label>
        <label className="field"><span>Through</span><input name="through" type="date" required defaultValue={today}/></label>
        <label className="field"><span>Location</span><select name="location"><option value="">All assigned locations</option>
          {records.filter(row=>row.kind==="location").map(row=><option key={row.id} value={row.id}>{row.title}</option>)}</select></label>
        <label className="field"><span>Technician</span><input name="detail" maxLength={180}/></label>
        <div className="actions"><button className="button primary" disabled={busy}>Run report</button>
          {report?<button type="button" className="button subtle" onClick={download}>Download CSV</button>:null}</div>
      </form>
      {error?<Failure>{error}</Failure>:null}
      {report?<>
        {report.scopeLimited?<p className="notice">This result reached the record limit. Narrow the date range to verify totals.</p>:null}
        <dl className="read-grid panel-gap">{report.metrics.map(item=><div key={item.label}><dt>{item.label}</dt>
          <dd><strong>{item.money?Money(item.value):item.value.toLocaleString()}</strong></dd></div>)}</dl>
        <div className="feed-list panel-gap">
          {report.rows.map(row=><button key={row.id} type="button" className="feed-item" disabled={!byId.has(row.id)}
            onClick={()=>{const record=byId.get(row.id);if(record)onOpen(record);}}>
            <span><strong>{row.title}</strong><small>{row.date}{row.group?" · "+row.group:""}{
              row.count!==null?" · "+row.count:row.capacity!==null?" · "+row.capacity+" capacity":""
            }</small></span>
            {row.value?<span>{Money(row.value)}</span>:null}<Status value={row.status}/>
          </button>)}
        </div>
        {!report.rows.length?<p className="empty-inline">No matching records.</p>:null}
      </>:null}
    </section>
  </>;
}
