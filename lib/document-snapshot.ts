import { createHash } from "node:crypto";
import { admin,must } from "./database";
import { assertOperator,assertReader,entityFor,recordById } from "./records";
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

export async function readIssuedDocument(token:string) {
  if(!/^[A-Za-z0-9_-]{43}$/.test(token))return null;
  const key=createHash("sha256").update(token).digest("hex");
  const saved=must(await admin().from("app_messages").select("record_id,document_snapshot")
    .eq("document_token_hash",key).gt("document_expires_at",new Date().toISOString()).maybeSingle());
  const stored=saved?.document_snapshot as AppRecord[]|undefined;
  const row=stored?.find(item=>item.id===saved?.record_id);
  if(!row || !["estimate","invoice"].includes(row.kind))return null;
  const fields=new Set([...(entityFor(row.kind).expose??[]),"document_number","document_logo","document_sender","document_terms","document_footer",
    "signed_name","signed_at","timezone"]);
  const data=Object.fromEntries(Object.entries(row.data).filter(([name])=>fields.has(name)));
  const customer=stored?.find(item=>item.id===row.customer_id&&item.kind==="customer");
  const rows:AppRecord[]=[{...row,data,assignee_id:null,parent_id:null,location_id:null}];
  if(customer)rows.push({...customer,data:{company:customer.data.company??null},assignee_id:null,parent_id:null,location_id:null});
  return {id:row.id,rows};
}
