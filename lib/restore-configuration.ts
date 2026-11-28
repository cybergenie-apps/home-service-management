import { admin,must } from "./database";
import { recoverableConfiguration } from "./configuration";
import type { Profile } from "./model";
import { assertManager,entityFor,prepareRecord,recordById,writePrepared } from "./records";
import { AppError } from "./validation";

export async function restoreConfiguration(profile:Profile,id:string,version:number) {
  assertManager(profile);
  const db=admin();
  const record=await recordById(db,id);
  if(record.version!==version)throw new AppError("Reopen this record before restoring it.",409,"STALE");
  if(record.status!=="archived"||!recoverableConfiguration.has(record.kind))
    throw new AppError("Choose an archived configuration record.",409,"DEPENDENCY");
  const event=must(await db.from("app_events").select("detail").eq("record_id",id).eq("type","status_changed")
    .eq("detail->>to","archived").order("id",{ascending:false}).limit(1).maybeSingle());
  const entity=entityFor(record.kind);
  const prior=event?.detail?.from;
  const status=typeof prior==="string"&&prior!=="archived"&&entity.states.includes(prior)?prior:entity.states[0];
  const prepared=await prepareRecord(db,{id,version,kind:record.kind,title:record.title,status,
    data:record.kind==="service"?{public:false}:{}},record,profile);
  return writePrepared(db,prepared,profile,{origin:"configuration_restore",message:"Restored archived configuration."});
}
