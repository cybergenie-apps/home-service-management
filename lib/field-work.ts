import { z } from "zod";
import { admin,must } from "./database";
import { isOperator,numberValue,type AppRecord,type Profile } from "./model";
import { assertOperator,assertReader,prepareRecord,recordById,writePrepared } from "./records";
import { AppError,parse,uuid } from "./validation";

type TaskSummary={id:string;title:string;status:string;version:number;required:boolean;assigneeId:string|null};
type Time={id:string;person_id:string;started_at:string;ended_at:string|null;note:string|null;version:number};
type PartUsage={id:string;part_name:string;quantity:number;unit_cost?:number;reversed_at:string|null};
type StockPart={id:string;title:string;stock:number};
export type FieldDetails={time:Time[];parts:PartUsage[];inventory:StockPart[];tasks:TaskSummary[]};

async function accessibleJob(profile:Profile,id:string) {
  if (!isOperator(profile) && profile.role!=="technician") throw new AppError("Open an assigned job.",403,"ACCESS");
  const job=await recordById(admin(),id);
  assertReader(profile,job);
  if(job.kind!=="job")throw new AppError("Open a job first.");
  return job;
}

export async function fieldWork(profile:Profile,id:string):Promise<FieldDetails> {
  const db=admin();
  const job=await accessibleJob(profile,id);
  const field=profile.role==="technician";
  const time=db.from("app_job_time").select("id,person_id,started_at,ended_at,note,version").eq("job_id",id).order("started_at",{ascending:false});
  if(field)time.eq("person_id",profile.id);
  const usageRows=db.from("app_material_usage");
  const parts=(field?usageRows.select("id,part_name,quantity,reversed_at"):
    usageRows.select("id,part_name,quantity,unit_cost,reversed_at")).eq("job_id",id).order("created_at",{ascending:false});
  let stock=db.from("app_records").select("id,title,data").eq("kind","part").eq("status","active").order("title");
  stock=job.location_id?stock.or("location_id.is.null,location_id.eq."+job.location_id):stock.is("location_id",null);
  const [workHours,usage,inventory,tasks]=await Promise.all([
    time.limit(100),parts.limit(100),stock.limit(500),
    db.from("app_records").select("id,title,status,version,data,assignee_id").eq("kind","job_task").eq("parent_id",id)
      .neq("status","archived").order("created_at").limit(200),
  ]);
  return {time:must(workHours) as Time[],parts:must(usage) as PartUsage[],
    inventory:(must(inventory)??[]).map(row=>({id:row.id,title:row.title,stock:numberValue(row.data.on_hand)})),
    tasks:(must(tasks)??[]).map(row=>({id:row.id,title:row.title,status:row.status,version:row.version,
      required:row.data.required_step===true,assigneeId:row.assignee_id}))};
}

export async function clockWork(profile:Profile,input:unknown) {
  const body=parse(z.discriminatedUnion("action",[
    z.object({id:uuid,action:z.literal("start"),request:uuid}),
    z.object({id:uuid,action:z.literal("stop"),request:uuid}),
    z.object({id:uuid,action:z.literal("manual"),request:uuid,person:uuid,
      start:z.iso.datetime({offset:true}),end:z.iso.datetime({offset:true}),note:z.string().trim().min(2).max(300)}),
  ]),input);
  await accessibleJob(profile,body.id);
  if (body.action==="manual") assertOperator(profile);
  return must(await admin().rpc("app_log_job_time",{
    p_job:body.id,p_actor:profile.id,p_action:body.action,p_request:body.request,
    p_person:body.action==="manual"?body.person:profile.id,
    p_start:body.action==="manual"?body.start:null,p_end:body.action==="manual"?body.end:null,
    p_note:body.action==="manual"?body.note:null,
  }));
}

export async function recordJobMaterial(profile:Profile,input:unknown) {
  const body=parse(z.discriminatedUnion("action",[
    z.object({action:z.literal("issue"),request:uuid,id:uuid,part:uuid,quantity:z.coerce.number().int().min(1).max(10000)}),
    z.object({action:z.literal("reverse"),id:uuid,request:uuid,note:z.string().trim().min(2).max(200)}),
  ]),input);
  await accessibleJob(profile,body.id);
  const row=must(await admin().rpc("app_use_job_material",{
    p_job:body.id,p_actor:profile.id,p_request:body.request,p_action:body.action,
    p_part:body.action==="issue"?body.part:null,p_quantity:body.action==="issue"?body.quantity:null,
    p_note:body.action==="reverse"?body.note:null,
  }));
  return profile.role==="technician"?{saved:true}:row;
}

export async function changeFieldTask(profile:Profile,input:unknown) {
  const body=parse(z.discriminatedUnion("action",[
    z.object({id:uuid,action:z.literal("add"),request:uuid,title:z.string().trim().min(2).max(180)}),
    z.object({id:uuid,action:z.literal("progress"),task:uuid,version:z.number().int().min(1),status:z.enum(["open","in_progress","done"])}),
  ]),input);
  const db=admin();
  const job=await accessibleJob(profile,body.id);
  const taskId=body.action==="add"?body.request:body.task;
  const current=must(await db.from("app_records").select("*").eq("id",taskId).maybeSingle()) as AppRecord|null;
  if(current&&(current.kind!=="job_task"||current.parent_id!==job.id))throw new AppError("Choose a task on this job.",404);
  if(body.action==="add"&&current) {
    if(current.title!==body.title||current.assignee_id!==profile.id||current.data.required_step!==false)
      throw new AppError("This task request was already used.",409,"STALE");
    return {saved:true};
  }
  if(body.action==="progress"&&(!current||current.status==="archived"))throw new AppError("Choose an active task on this job.",404);
  const draft=await prepareRecord(db,{id:taskId,kind:"job_task",
    title:body.action==="add"?body.title:current!.title,status:body.action==="add"?"open":body.status,
    version:body.action==="progress"?body.version:undefined,
    data:body.action==="add"?{job:job.id,location:job.location_id,assignee:profile.id,required_step:false}:{job:job.id}},current??undefined);
  await writePrepared(db,draft,profile,{origin:body.action==="add"?"job_task_create":"job_task_progress"});
  return {saved:true};
}
