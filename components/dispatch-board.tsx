"use client";

import { useState,type FormEvent } from "react";
import type { AppRecord } from "@/lib/model";
import { stringValue,valueArray } from "@/lib/model";
import { customStatus } from "@/lib/custom-fields";
import { byTechnician,dispatchJobs,localDay } from "@/lib/dispatch";
import { localInput } from "@/lib/validation";
import { displayDate,Failure,Glyph,messageOf,requestJson,Status } from "./ui";

export function DispatchBoard({records,zone,onOpen,reload}:{
  records:AppRecord[];zone:string;onOpen:(row:AppRecord)=>void;reload:()=>Promise<unknown>;
}) {
  const [day,setDay] = useState(() => localDay(new Date(),zone));
  const [location,setLocation] = useState("");
  const [selected,setSelected] = useState<{job:string;tech:string;from?:string}>();
  const [error,setError] = useState("");
  const [notice,setNotice] = useState("");
  const [busy,setBusy] = useState(false);
  const scoped = records.filter(row => !location || row.location_id===location || row.id===location);
  const active=records.filter(row=>row.kind==="technician"&&row.status==="active"&&(!location||!row.location_id||row.location_id===location));
  const jobs = dispatchJobs(scoped,day,zone);
  const occupied=new Set(jobs.flatMap(job=>valueArray(job.data.technicians)));
  const lanes=records.filter(row=>row.kind==="technician"&&(active.includes(row)||occupied.has(row.id)));
  const laneIds=new Set(lanes.map(row=>row.id));
  const statuses=customStatus(records,"job");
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
      const slots=[...new Set([...valueArray(current.data.technicians).filter(id=>id!==selected?.from),tech.id])];
      const accounts=records.filter(row=>slots.includes(row.id)).map(row=>row.assignee_id);
      const assignee=accounts.includes(current.assignee_id)&&current.assignee_id?current.assignee_id:tech.assignee_id;
      await requestJson<AppRecord>("record",{
        id:current.id,version:current.version,kind:current.kind,title:current.title,status:current.status==="new"?"scheduled":current.status,
        data:{starts_at:String(fields.get("start")),ends_at:String(fields.get("end")),technicians:slots,assignee},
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
      {[...lanes,undefined].map(tech => {
        const queue=tech?byTechnician(jobs,tech.id):jobs.filter(job=>!valueArray(job.data.technicians).some(id=>laneIds.has(id)));
        return <section className="panel feed-panel" key={tech?.id ?? "unassigned"}
          onDragOver={tech?.status==="active"?event=>event.preventDefault():undefined} onDrop={tech?.status==="active"?event=>{
            event.preventDefault();
            const [jobId,from]=event.dataTransfer.getData("text/plain").split("|");
            const job=jobs.find(row=>row.id===jobId);
            if(job&&["new","scheduled","in_progress"].includes(job.status))setSelected({job:job.id,tech:tech.id,from:from||undefined});
          }:undefined}>
          <div className="panel-heading"><div><h2>{tech?.title ?? "Unassigned / unavailable slot"}{tech&&tech.status!=="active"?" (inactive)":""}</h2><p>{queue.length} {queue.length===1?"visit":"visits"}</p></div>
            <span className="feature-icon"><Glyph name="calendar" size={17}/></span></div>
          {queue.length ? <div className="feed-list">{queue.map(row=><article key={row.id} className="dispatch-visit"
            draggable={["new","scheduled","in_progress"].includes(row.status)} onDragStart={event=>event.dataTransfer.setData("text/plain",row.id+"|"+(tech?.id??""))}>
            <button type="button" className="feed-item" onClick={()=>onOpen(row)}>
              <span><strong>{stringValue(row.data.document_number)} {row.title}</strong>
              <small>{displayDate(row.starts_at,stringValue(row.data.timezone)||zone)}</small></span>
              <Status value={row.status} label={statuses.get(row.status)?.label} tone={statuses.get(row.status)?.tone}/>
            </button>
            {["new","scheduled","in_progress"].includes(row.status) ? <button type="button" className="button subtle small" aria-label={"Reschedule "+row.title}
              onClick={()=>setSelected({job:row.id,tech:tech?.status==="active"?tech.id:"",from:tech?.id??valueArray(row.data.technicians)[0]})}>Reschedule</button>:null}
          </article>)}</div>:<p className="empty-inline">No visits assigned.</p>}
        </section>;
      })}
    </div>
  </>;
}
