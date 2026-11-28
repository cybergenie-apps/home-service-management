import { z } from "zod";
import { csvCell } from "./csv";
import { admin,must } from "./database";
import { stringValue,type Profile } from "./model";
import { assertOperator,assertReader,defaultZone,recordById } from "./records";
import { AppError,parse,toInstant,uuid } from "./validation";

export type WorkHour={id:string;version:number;worker:string;job:string;location:string;zone:string;starts_at:string;ends_at:string;
  counted_seconds:number;note:string|null;correction_count:number};

export async function workHours(profile:Profile,params:URLSearchParams) {
  assertOperator(profile);
  const filter=parse(z.object({from:z.iso.date(),through:z.iso.date(),location:uuid.or(z.literal("")).default(""),
    worker:uuid.or(z.literal("")).default("")}),Object.fromEntries(params));
  if(filter.through<filter.from || Date.parse(filter.through)-Date.parse(filter.from)>92*86400000)
    throw new AppError("Choose a pay period of up to 93 calendar days.");
  const location=profile.role==="staff"&&profile.location_id?profile.location_id:filter.location;
  const db=admin();
  let zone=defaultZone;
  if(location) {
    const row=await recordById(db,location);
    assertReader(profile,row);
    if(row.kind!=="location")throw new AppError("Choose a location.");
    zone=stringValue(row.data.timezone)||zone;
  }
  const endDay=new Date(Date.parse(filter.through+"T00:00Z")+86400000).toISOString().slice(0,10);
  const query={p_actor:profile.id,p_location:location||null,p_worker:filter.worker||null,
    p_from:toInstant(filter.from+"T00:00",zone),p_through:toInstant(endDay+"T00:00",zone)};
  const rows:WorkHour[]=[];
  for(let offset=0;;offset+=500) {
    const chunk=must(await db.rpc("app_work_hours_report",query).range(offset,offset+499)) as WorkHour[];
    rows.push(...chunk);
    if(chunk.length<500)break;
  }
  return {rows,zone,seconds:rows.reduce((sum,row)=>sum+Number(row.counted_seconds),0)};
}

export async function exportWorkHours(profile:Profile,params:URLSearchParams) {
  const report=await workHours(profile,params);
  const header=["Worker","Job or activity","Location","Start timestamp","End timestamp","Pay period seconds","Pay period hours","Reason","Corrections"];
  const rows=report.rows.map(row=>[row.worker,row.job,row.location,row.starts_at,row.ends_at,row.counted_seconds,
    (Number(row.counted_seconds)/3600).toFixed(4),row.note,row.correction_count]);
  return new Response([header,...rows,["Total","","","","",report.seconds,(report.seconds/3600).toFixed(4)]]
    .map(row=>row.map(csvCell).join(",")).join("\r\n"),{headers:{
      "Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="work-hours.csv"',"Cache-Control":"no-store",
    }});
}

const times={request:uuid,start:z.iso.datetime({offset:true}),end:z.iso.datetime({offset:true}),reason:z.string().trim().min(2).max(300)};
export async function changeWorkHours(profile:Profile,input:unknown) {
  assertOperator(profile);
  const body=parse(z.discriminatedUnion("action",[
    z.object({action:z.literal("add"),worker:uuid,location:uuid,...times}),
    z.object({action:z.literal("correct"),entry:uuid,version:z.number().int().min(1),...times}),
  ]),input);
  return must(await admin().rpc("app_change_work_hours",{
    p_actor:profile.id,p_request:body.request,p_action:body.action,
    p_entry:body.action==="correct"?body.entry:null,p_version:body.action==="correct"?body.version:null,
    p_worker:body.action==="add"?body.worker:null,p_location:body.action==="add"?body.location:null,
    p_start:body.start,p_end:body.end,p_reason:body.reason,
  }));
}
