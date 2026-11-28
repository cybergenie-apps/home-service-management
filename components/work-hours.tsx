"use client";

import { useState,type FormEvent } from "react";
import type { AppRecord,Profile } from "@/lib/model";
import type { WorkHour } from "@/lib/work-hours";
import { localInput,toInstant } from "@/lib/validation";
import { displayDate,Failure,messageOf,requestJson } from "./ui";

type HoursReport={rows:WorkHour[];seconds:number;zone:string};
const hours=(seconds:number)=>(seconds/3600).toLocaleString(undefined,{maximumFractionDigits:2});

export function WorkHours({zone,records,people}:{zone:string;records:AppRecord[];people:Profile[]}) {
  const [today]=useState(()=>new Intl.DateTimeFormat("sv-SE",{timeZone:zone,dateStyle:"short"}).format(new Date()));
  const [params,setParams]=useState("");
  const [report,setReport]=useState<HoursReport>();
  const [entry,setEntry]=useState<WorkHour|"add">();
  const [request,setRequest]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const locations=records.filter(row=>row.kind==="location"&&row.status==="active");
  const workers=people.filter(person=>["owner","manager","staff","technician"].includes(person.role));
  async function run(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();setBusy(true);setError("");
    const filters=new URLSearchParams(Array.from(new FormData(event.currentTarget),([key,value])=>[key,String(value)])).toString();
    try {
      setReport(await requestJson<HoursReport>("jobs/hours?"+filters));
      setParams(filters);setEntry(undefined);setNotice("");
    } catch(error){setError(messageOf(error));}finally{setBusy(false);}
  }
  function edit(value:WorkHour|"add") {
    setEntry(value);setRequest(crypto.randomUUID());setNotice("");setError("");
  }
  async function save(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();if(!entry)return;
    setBusy(true);setError("");
    const form=new FormData(event.currentTarget);
    const location=String(form.get("location"));
    const localZone=entry==="add"?String(locations.find(row=>row.id===location)?.data.timezone||zone):entry.zone||zone;
    try {
      await requestJson("jobs/hours",{request,...(entry==="add"?{action:"add",location,worker:form.get("worker")}:
        {action:"correct",entry:entry.id,version:entry.version}),
        start:toInstant(String(form.get("start")),localZone),end:toInstant(String(form.get("end")),localZone),reason:form.get("reason")});
      setEntry(undefined);setNotice("Hours saved.");
      if(params)setReport(await requestJson<HoursReport>("jobs/hours?"+params));
    }catch(error){setError(messageOf(error));}finally{setBusy(false);}
  }
  return <>
    <div className="view-heading"><div><h1>Work hours</h1><p>Review completed time entries and export a pay period.</p></div>
      <button type="button" className="button subtle" onClick={()=>edit("add")}>Add standalone hours</button></div>
    <section className="panel feed-panel">
      <form className="form-grid" onSubmit={run}>
        <label className="field"><span>From</span><input name="from" type="date" required defaultValue={today}/></label>
        <label className="field"><span>Through</span><input name="through" type="date" required defaultValue={today}/></label>
        <label className="field"><span>Location</span><select name="location"><option value="">All assigned locations</option>
          {locations.map(row=><option key={row.id} value={row.id}>{row.title}</option>)}</select></label>
        <label className="field"><span>Worker</span><select name="worker"><option value="">All workers</option>
          {workers.map(person=><option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
        <div className="actions"><button className="button primary" disabled={busy}>Run hours report</button>
          {params?<a className="button subtle" href={"/api/jobs/hours/export?"+params}>Download payroll CSV</a>:null}</div>
      </form>
      {error?<Failure>{error}</Failure>:null}
      {notice?<p className="notice" role="status">{notice}</p>:null}
      {entry?<section className="panel-gap pad-divider">
        <h2>{entry==="add"?"Add standalone hours":"Correct hours"}</h2>
        <form className="form-grid panel-gap" onSubmit={save} key={request}>
          {entry==="add"?<>
            <label className="field"><span>Entry worker</span><select name="worker" required>{workers.map(person=><option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
            <label className="field"><span>Entry location</span><select name="location" required>{locations.map(row=><option key={row.id} value={row.id}>{row.title}</option>)}</select></label>
          </>:<p className="muted">{entry.worker} · {entry.job} · {(entry.zone||zone).replaceAll("_"," ")}</p>}
          <label className="field"><span>Start</span><input name="start" type="datetime-local" step="1" required
            defaultValue={entry==="add"?"":localInput(entry.starts_at,entry.zone||zone)}/></label>
          <label className="field"><span>End</span><input name="end" type="datetime-local" step="1" required
            defaultValue={entry==="add"?"":localInput(entry.ends_at,entry.zone||zone)}/></label>
          <label className="field"><span>Reason</span><input name="reason" minLength={2} maxLength={300} required/></label>
          <div className="actions"><button className="button primary" disabled={busy}>Save hours</button>
            <button type="button" className="button subtle" onClick={()=>setEntry(undefined)}>Cancel</button></div>
        </form>
      </section>:null}
      {report?<section className="panel-gap pad-divider">
        <h2>{hours(report.seconds)} hours in the selected period</h2>
        <p className="muted">Entries crossing midnight count only the portion inside the selected dates in {report.zone.replaceAll("_"," ")}.</p>
        <ul className="payment-list">
          {report.rows.map(row=><li key={row.id}>
            <div><strong>{row.worker} · {row.job}</strong>
              <small>{displayDate(row.starts_at,row.zone||zone)} – {displayDate(row.ends_at,row.zone||zone)} · {row.location}</small>
              {row.note?<small>{row.note}{row.correction_count?" · Corrections: "+row.correction_count:""}</small>:null}
            </div><strong>{hours(Number(row.counted_seconds))} hr</strong>
            <button type="button" className="button subtle small" onClick={()=>edit(row)}>Correct hours</button>
          </li>)}
        </ul>
        {!report.rows.length?<p className="muted">No completed time entries in this period.</p>:null}
      </section>:null}
    </section>
  </>;
}
