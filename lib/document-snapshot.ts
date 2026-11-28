import { admin,must } from "./database";
import { assertOperator,assertReader,recordById } from "./records";
import type { AppRecord,Profile } from "./model";
import { AppError } from "./validation";

export async function collectDocument(row:AppRecord) {
  if(!["estimate","invoice"].includes(row.kind)) return null;
  const ids=[...new Set([row.customer_id,row.location_id,row.parent_id,
    ...Object.values(row.data).flatMap<unknown>(value=>Array.isArray(value)?value:[value]).filter((value):value is string=>
      typeof value==="string"&&/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)),
  ].filter((id):id is string=>!!id))].slice(0,50);
  const records=ids.length ? must(await admin().from("app_records").select("*").in("id",ids)) as AppRecord[]:[];
  return [
    row,
    ...records.filter(record=>record.id!==row.id).map(record=>({...record,data:{company:record.data.company??null}})),
  ];
}

export async function readDocumentSnapshot(profile:Profile,id:string,message:string) {
  assertOperator(profile);
  const db=admin();
  const record=await recordById(db,id);
  assertReader(profile,record);
  const row=must(await db.from("app_messages").select("document_snapshot").eq("id",message).eq("record_id",id).maybeSingle());
  if(!row?.document_snapshot) throw new AppError("This sent document is unavailable.",404);
  return {records:row.document_snapshot as AppRecord[]};
}
