"use client";
import type { AppRecord } from "@/lib/model";
import { displayDate,Status } from "./ui";

export function ProjectSummary({project,records,zone,onOpen}:{project:AppRecord;records:AppRecord[];zone:string;onOpen:(row:AppRecord)=>void}) {
  const visits=records.filter(row=>row.kind==="job"&&row.data.project===project.id).sort((a,b)=>
    (a.starts_at||"z").localeCompare(b.starts_at||"z"));
  const active=visits.filter(row=>!["cancelled","archived"].includes(row.status));
  const finished=active.filter(row=>row.status==="completed").length;
  const jobs=new Set(visits.map(row=>row.id));
  const estimates=new Set(visits.flatMap(row=>row.parent_id?[row.parent_id]:[]));
  const paperwork=records.filter(row=>estimates.has(row.id)||row.kind==="invoice"&&!!row.parent_id&&jobs.has(row.parent_id));
  return <section className="pad-divider panel-gap">
    <h3>Project progress</h3><p>{finished} of {active.length} scheduled or planned jobs completed.</p>
    {active.length?<progress max={active.length} value={finished} aria-label="Project job progress"/>:null}
    {visits.map(row=><button type="button" className="feed-item" key={row.id} onClick={()=>onOpen(row)}>
      <span><strong>{row.title}</strong><small>{displayDate(row.starts_at,zone)}</small></span><Status value={row.status}/>
    </button>)}
    {paperwork.length?<><h3>Estimates and invoices</h3>{paperwork.map(row=><button type="button" className="feed-item" key={row.id}
      onClick={()=>onOpen(row)}><span>{row.title}</span><Status value={row.status}/></button>)}</>:null}
  </section>;
}
