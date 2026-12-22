import { createHash } from "node:crypto";
import { admin,must } from "./database";
import { assertManager,assertOperator,assertReader,entityFor,recordById } from "./records";
import { canView, valueArray, type AppRecord, type Profile } from "./model";
import { recipientCurrent } from "./intake";
import { AppError } from "./validation";

function documentReferences(row:AppRecord) {
  const entity=entityFor(row.kind);
  const references=new Map<string,string>();
  for(const field of entity.fields) {
    if(!field.target) continue;
    const value=row.data[field.key];
    for(const id of typeof value==="string"?[value]:valueArray(value)) references.set(id,field.target);
  }
  if(row.customer_id) references.set(row.customer_id,"customer");
  if(row.location_id) references.set(row.location_id,"location");
  return references;
}

function documentReferenceVisible(row:AppRecord, related:AppRecord, profile?:Profile) {
  if(!profile || profile.role!=="staff" || !profile.location_id) return true;
  return related.location_id===profile.location_id || related.kind==="location" && related.id===profile.location_id ||
    !related.location_id && (related.kind==="service" || related.kind==="customer" && related.id===row.customer_id);
}

function documentLabel(row:AppRecord):AppRecord {
  // Keep the location for authorization when a stored snapshot is read later.
  return {id:row.id,kind:row.kind,title:row.title,status:"",data:row.kind==="customer"?{company:row.data.company??null}:{},
    location_id:row.location_id,customer_id:null,parent_id:null,assignee_id:null,starts_at:null,ends_at:null,
    hold_until:null,amount_cents:0,version:0,created_at:"",updated_at:""};
}

export function visibleDocumentSnapshot(id:string, stored:AppRecord[], profile?:Profile) {
  const row=stored.find(item=>item.id===id && ["estimate","invoice"].includes(item.kind));
  if(!row || profile && !canView(profile,row)) return null;
  const refs=documentReferences(row);
  const linked=stored.filter(item=>item.id!==row.id && refs.get(item.id)===item.kind && documentReferenceVisible(row,item,profile));
  return [row,...linked.map(documentLabel)];
}

export async function collectDocument(row:AppRecord,profile?:Profile) {
  if(!["estimate","invoice"].includes(row.kind)) return null;
  const ids=[...documentReferences(row).keys()];
  const records=ids.length ? must(await admin().from("app_records").select("*").in("id",ids)) as AppRecord[]:[];
  return visibleDocumentSnapshot(row.id,[row,...records],profile);
}

export async function readDocumentSnapshot(profile:Profile,id:string,message:string) {
  assertOperator(profile);
  const db=admin();
  const record=await recordById(db,id);
  assertReader(profile,record);
  const row=must(await db.from("app_messages").select("document_snapshot,record_generation,recipient_customer_id").eq("id",message).eq("record_id",id).maybeSingle());
  if(!row?.document_snapshot||profile.role==="staff"&&profile.location_id&&
    (row.record_generation!==record.access_generation||row.recipient_customer_id!==record.customer_id))
      throw new AppError("This sent document is unavailable.",404);
  const records=visibleDocumentSnapshot(id,row.document_snapshot as AppRecord[],profile);
  if(!records) throw new AppError("This sent document is unavailable.",404);
  return {records};
}

export async function readIssuedDocument(token:string) {
  if(!/^[A-Za-z0-9_-]{43}$/.test(token))return null;
  const key=createHash("sha256").update(token).digest("hex");
  const db=admin();
  const saved=must(await db.from("app_messages").select("record_id,document_snapshot,status,recipient_customer_id,record_generation,contact_generation,portal_expires_at")
    .eq("document_token_hash",key).gt("document_expires_at",new Date().toISOString()).maybeSingle());
  if(!saved) return null;
  if(!["sent","delivered","simulated"].includes(saved.status) &&
    (!["queued","retry","sending"].includes(saved.status)|| !await recipientCurrent(db,saved))) return null;
  const stored=saved?.document_snapshot as AppRecord[]|undefined;
  const row=stored?.find(item=>item.id===saved?.record_id);
  if(!row || !["estimate","invoice"].includes(row.kind))return null;
  const fields=new Set([...(entityFor(row.kind).expose??[]),"document_number","document_logo","document_sender","document_terms","document_footer",
    "signed_name","signed_at","signed_service_label","signed_customer_name","office_accepted_at","timezone"]);
  const data=Object.fromEntries(Object.entries(row.data).filter(([name])=>fields.has(name)));
  const customer=stored?.find(item=>item.id===row.customer_id&&item.kind==="customer");
  const rows:AppRecord[]=[{...row,data,assignee_id:null,parent_id:null,location_id:null}];
  if(customer)rows.push({...documentLabel(customer),location_id:null});
  if(row.kind==="estimate") {
    const service=stored?.find(item=>item.id===row.data.service&&item.kind==="service");
    if(service)rows.push({...documentLabel(service),location_id:null});
  }
  return {id:row.id,rows};
}


export async function revokeMessageLinks(profile:Profile,id:string,message:string) {
  assertManager(profile);
  const db=admin();
  assertReader(profile,await recordById(db,id));
  must(await db.rpc("app_revoke_message_links",{p_actor:profile.id,p_record:id,p_message:message}));
  return {status:"revoked"};
}
