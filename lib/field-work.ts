import { z } from "zod";
import { admin,must } from "./database";
import type { Profile } from "./model";
import { assertOperator,assertReader,recordById } from "./records";
import { AppError,parse,uuid } from "./validation";

export async function fieldWork(profile:Profile,id:string) {
  const db=admin(),job=await recordById(db,id);
  assertReader(profile,job);
  if (job.kind!=="job") throw new AppError("Open a job first.");
  const time=db.from("app_job_time").select("id,person_id,started_at,ended_at,note").eq("job_id",id).order("started_at",{ascending:false});
  if (profile.role==="technician") time.eq("person_id",profile.id);
  const result=must(await time.limit(30));
  const parts=profile.role==="technician"?[]:must(await db.from("app_material_usage").select("*").eq("job_id",id).order("created_at",{ascending:false}).limit(50));
  return {time:result,parts};
}

export async function clockWork(profile:Profile,input:unknown) {
  const body=parse(z.discriminatedUnion("action",[
    z.object({id:uuid,action:z.literal("start"),request:uuid}),
    z.object({id:uuid,action:z.literal("stop"),request:uuid}),
    z.object({id:uuid,action:z.literal("manual"),request:uuid,person:uuid,
      start:z.iso.datetime({offset:true}),end:z.iso.datetime({offset:true}),note:z.string().trim().min(2).max(300)}),
  ]),input);
  const db=admin();
  assertReader(profile,await recordById(db,body.id));
  if (body.action==="manual") assertOperator(profile);
  return must(await db.rpc("app_log_job_time",{
    p_job:body.id,p_actor:profile.id,p_action:body.action,p_request:body.request,
    p_person:body.action==="manual"?body.person:profile.id,
    p_start:body.action==="manual"?body.start:null,p_end:body.action==="manual"?body.end:null,
    p_note:body.action==="manual"?body.note:null,
  }));
}

export async function recordJobMaterial(profile:Profile,input:unknown) {
  assertOperator(profile);
  const body=parse(z.discriminatedUnion("action",[
    z.object({action:z.literal("issue"),request:uuid,id:uuid,part:uuid,quantity:z.coerce.number().int().min(1).max(10000)}),
    z.object({action:z.literal("reverse"),id:uuid,request:uuid,note:z.string().trim().min(2).max(200)}),
  ]),input);
  const db=admin();
  assertReader(profile,await recordById(db,body.id));
  return must(await db.rpc("app_use_job_material",{
    p_job:body.id,p_actor:profile.id,p_request:body.request,p_action:body.action,
    p_part:body.action==="issue"?body.part:null,p_quantity:body.action==="issue"?body.quantity:null,
    p_note:body.action==="reverse"?body.note:null,
  }));
}
