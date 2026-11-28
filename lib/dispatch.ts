import type { AppRecord } from "./model";
import { valueArray } from "./model";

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
