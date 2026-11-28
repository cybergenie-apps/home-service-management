import type { AppRecord } from "./model";
import { numberValue,valueArray } from "./model";

export function localDay(instant: Date, zone:string) {
  return new Intl.DateTimeFormat("sv-SE",{timeZone:zone,dateStyle:"short"}).format(instant);
}

export function dispatchJobs(records:AppRecord[], day:string, zone:string) {
  return records.filter(row => row.kind==="job" && row.status!=="cancelled" && row.status!=="archived" &&
    !!row.starts_at && localDay(new Date(row.starts_at),String(row.data.timezone ?? zone))===day)
    .sort((a,b) => a.starts_at!.localeCompare(b.starts_at!));
}

export function byTechnician(jobs:AppRecord[], technician?:string) {
  return jobs.filter(job => technician ? valueArray(job.data.technicians).includes(technician) :
    valueArray(job.data.technicians).length===0);
}

export function customerHistory(records:AppRecord[], job:AppRecord) {
  const linked = job.customer_id ? records.filter(row => row.id!==job.id && row.customer_id===job.customer_id &&
    ["job","invoice"].includes(row.kind)) : [];
  return {
    visits:linked.filter(row => row.kind==="job" && row.status==="completed").length,
    collected:linked.filter(row => row.kind==="invoice").reduce((total,row) => total+numberValue(row.data.paid_cents),0),
    recent:linked.sort((a,b) => (b.starts_at ?? b.created_at).localeCompare(a.starts_at ?? a.created_at)).slice(0,12),
  };
}
