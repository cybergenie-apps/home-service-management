"use client";

import { useState,type FormEvent } from "react";
import type { AppRecord } from "@/lib/model";
import { closedStates,stringValue,valueArray } from "@/lib/model";
import { byTechnician,customerHistory,dispatchJobs,localDay } from "@/lib/dispatch";
import { localInput } from "@/lib/validation";
import { displayDate,Failure,Glyph,messageOf,Money,requestJson,Status } from "./ui";

export function DispatchBoard({records,zone,onOpen,reload}:{
  records:AppRecord[];zone:string;onOpen:(row:AppRecord)=>void;reload:()=>Promise<unknown>;
}) {
  const [day,setDay] = useState(() => localDay(new Date(),zone));
  const [location,setLocation] = useState("");
  const [selected,setSelected] = useState<{job:string;tech:string}>();
  const [error,setError] = useState("");
  const [notice,setNotice] = useState("");
  const [busy,setBusy] = useState(false);
  const scoped = records.filter(row => !location || row.location_id===location || row.id===location);
  const active = scoped.filter(row => row.kind==="technician" && row.status==="active");
  const jobs = dispatchJobs(scoped,day,zone);
  const current = jobs.find(row => row.id===selected?.job);
  const currentZone = stringValue(current?.data.timezone) || zone;

  async function reschedule(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!current) return;
    setBusy(true);setNotice("");setError("");
    const fields = new FormData(event.currentTarget);
    const tech = active.find(row=>row.id===fields.get("technician"));
    try {
      if (!tech) throw new Error("Select a technician.");
      await requestJson<AppRecord>("record",{
        id:current.id,version:current.version,kind:current.kind,title:current.title,status:current.status==="new"?"scheduled":current.status,
        data:{starts_at:String(fields.get("start")),ends_at:String(fields.get("end")),technicians:[tech.id],
          ...(tech.assignee_id ? {assignee:tech.assignee_id}:{}),},
      });
      await reload();setSelected(undefined);setNotice("Visit rescheduled.");
    } catch (error) {setError(messageOf(error));}
    finally {setBusy(false);}
  }

  return <>
    <div className="view-heading"><div><h1>Dispatch board</h1><p>Review the day by technician and move visits as plans change.</p></div>
      <div className="actions">
        <input aria-label="Dispatch date" type="date" value={day} onChange={event=>{setDay(event.target.value);setSelected(undefined);}}/>
        <select aria-label="Dispatch location" value={location} onChange={event=>{setLocation(event.target.value);setSelected(undefined);}}>
          <option value="">All locations</option>{records.filter(row=>row.kind==="location").map(row=><option key={row.id} value={row.id}>{row.title}</option>)}
        </select>
      </div>
    </div>
    {error?<Failure>{error}</Failure>:null}
    {notice?<p className="notice" role="status">{notice}</p>:null}
    {current && selected ? <section className="panel feed-panel" aria-labelledby="dispatch-move">
      <div className="panel-heading"><div><h2 id="dispatch-move">Reschedule {current.title}</h2><p>The selected slot is checked when you save.</p></div></div>
      <form className="form-grid dispatch-form" key={current.id+selected.tech} onSubmit={reschedule}>
        <label className="field"><span>Technician</span><select name="technician" required defaultValue={selected.tech}>
          <option value="">Choose a technician</option>{active.filter(row=>!row.location_id || row.location_id===current.location_id)
            .map(row=><option key={row.id} value={row.id}>{row.title}</option>)}
        </select></label>
        <label className="field"><span>Work starts</span><input type="datetime-local" name="start" required
          defaultValue={localInput(current.starts_at!,currentZone)}/></label>
        <label className="field"><span>Work ends</span><input type="datetime-local" name="end" required
          defaultValue={current.ends_at ? localInput(current.ends_at,currentZone) : ""}/></label>
        <div className="actions"><button type="submit" className="button primary" disabled={busy}>Save schedule</button>
          <button type="button" className="button subtle" onClick={()=>setSelected(undefined)}>Cancel</button></div>
      </form>
    </section>:null}
    <div className="dispatch-lanes">
      {[...active,undefined].map(tech => {
        const queue = byTechnician(jobs,tech?.id);
        return <section className="panel feed-panel" key={tech?.id ?? "unassigned"}
          onDragOver={tech ? event=>event.preventDefault():undefined} onDrop={tech ? event=>{
            event.preventDefault();
            const job = jobs.find(row=>row.id===event.dataTransfer.getData("text/plain"));
            if (job && !closedStates.has(job.status)) setSelected({job:job.id,tech:tech.id});
          }:undefined}>
          <div className="panel-heading"><div><h2>{tech?.title ?? "Unassigned"}</h2><p>{queue.length} {queue.length===1?"visit":"visits"}</p></div>
            <span className="feature-icon"><Glyph name="calendar" size={17}/></span></div>
          {queue.length ? <div className="feed-list">{queue.map(row=><article key={row.id} className="dispatch-visit"
            draggable={!closedStates.has(row.status)} onDragStart={event=>event.dataTransfer.setData("text/plain",row.id)}>
            <button type="button" className="feed-item" onClick={()=>onOpen(row)}>
              <span><strong>{stringValue(row.data.document_number)} {row.title}</strong>
              <small>{displayDate(row.starts_at,stringValue(row.data.timezone)||zone)}</small></span>
              <Status value={row.status}/>
            </button>
            {!closedStates.has(row.status) ? <button type="button" className="button subtle small" aria-label={"Reschedule "+row.title}
              onClick={()=>setSelected({job:row.id,tech:valueArray(row.data.technicians)[0] ?? ""})}>Reschedule</button>:null}
          </article>)}</div>:<p className="empty-inline">No visits assigned.</p>}
        </section>;
      })}
    </div>
  </>;
}

export function JobCustomerHistory({record,records,zone,onOpen}:{
  record:AppRecord;records:AppRecord[];zone:string;onOpen:(row:AppRecord)=>void;
}) {
  const history = customerHistory(records,record);
  return <section className="panel-gap pad-divider">
    <h3>Customer work and payment history</h3>
    <p>{history.visits} completed {history.visits===1?"visit":"visits"} · {Money(history.collected)} collected</p>
    {history.recent.length ? <div className="feed-list linked">{history.recent.map(row=><button type="button" key={row.id} className="feed-item"
      onClick={()=>onOpen(row)}>
      <span><strong>{stringValue(row.data.document_number)} {row.title}</strong><small>
        {displayDate(row.starts_at ?? row.created_at,stringValue(row.data.timezone)||zone)}
        {row.kind==="invoice" ? " · "+Money(Number(row.data.paid_cents ?? 0))+" collected":""}
      </small></span><Status value={row.status}/>
    </button>)}</div>:<p className="muted">This customer has no earlier visits or invoices in your workspace.</p>}
  </section>;
}
