import { createHash, randomUUID } from "node:crypto";
import { admin, first, integrationsMode, must } from "./database";
import type { AppRecord, Charge, EventRow, FileRow, MessageRow, Profile } from "./model";
import { canView, isOperator, numberValue, stringValue } from "./model";
import { createPortalLink, portalRecord, portalView } from "./intake";
import { assertManager, assertOperator, assertReader, copiedValue, definition, entityFor, prepareRecord, recordById, writePrepared } from "./records";
import { AppError, draftSchema, fieldToDraft, localInput, parse } from "./validation";
import { csvCell, readCsv } from "./csv";
import { queueMessage, queueUpdate } from "./messages";
import { visibleDocumentSnapshot } from "./document-snapshot";

export function stableUuid(value:string) {
  const hex = createHash("sha256").update(value).digest("hex");
  return [hex.slice(0,8),hex.slice(8,12),"4"+hex.slice(13,16),"a"+hex.slice(17,20),hex.slice(20,32)].join("-");
}

export async function recordDetails(profile:Profile,id:string) {
  const db = admin();
  const row = await recordById(db,id);
  assertReader(profile,row);
  const files = must(await db.from("app_files").select("id,filename,mime,created_at")
    .eq("record_id",id).order("created_at",{ascending:false}).limit(30)) as FileRow[];
  if (profile.role === "customer") return {view:await portalView(db,row),files:[],events:[],messages:[],payments:[]};
  let eventQuery = db.from("app_events").select("id,actor_id,type,detail,created_at").eq("record_id",id);
  if(profile.role==="staff"&&profile.location_id&&row.access_changed_at)eventQuery=eventQuery.gte("created_at",row.access_changed_at);
  if (profile.role === "vendor") eventQuery = eventQuery.in("type",["created","status_changed","updated"]);
  const events = must(await eventQuery.order("id",{ascending:false}).limit(30)) as EventRow[];
  if (profile.role === "vendor" || profile.role==="technician") return {files,events:events.filter(event=>
    ["created","status_changed","updated"].includes(event.type)),messages:[],payments:[]};
  const [messageResult,paymentResult,creditResult] = await Promise.all([
    db.from("app_messages").select("*").eq("record_id",id).order("created_at",{ascending:false}).limit(20),
    db.from("app_payments").select("*").eq("record_id",id).order("created_at",{ascending:false}).limit(20),
    db.from("app_credit_uses").select("pass_id").eq("pass_id",id).eq("cycle",row.data.credit_cycle ?? 0),
  ]);
  const history=must(messageResult) as MessageRow[];
  const scoped=profile.role==="staff"&&!!profile.location_id;
  const messages=scoped?history.filter(job=>job.record_generation===row.access_generation&&job.recipient_customer_id===row.customer_id):history;
  const payments=must(paymentResult) as Charge[];
  const pending=payments.length?must(await db.from("app_refund_requests").select("id,payment_id,requested_amount,amount,status")
    .in("payment_id",payments.map(payment=>payment.id)).in("status",["pending","submitted"]))??[]:[];

  const snapshotIds=messages.filter(row=>row.document_snapshot).map(row=>row.id);
  const attempts=snapshotIds.length?must(await db.from("app_message_attempts").select("message_id,attempt,status,error")
    .in("message_id",snapshotIds).order("attempt"))??[]:[];
  return {record:isOperator(profile)&&definition.entities.some(entity=>entity.key===row.kind&&entity.payments?.length)?row:undefined,
    files,events,messages:messages.map(job=>({...job,
    document_snapshot:job.document_snapshot?visibleDocumentSnapshot(id,job.document_snapshot,profile):null,
    delivery_history:attempts.filter(row=>row.message_id===job.id)})),
    payments:payments.map(payment=>({...payment,refund_request:pending.find(request=>request.payment_id===payment.id)??null})),creditsUsed:(must(creditResult) as unknown[]).length};
}

export async function teamDirectory(profile:Profile) {
  if (!isOperator(profile)) return [];
  const db = admin();
  let query=db.from("app_profiles").select("id,name,role,active,location_id").neq("role","customer").eq("active",true);
  if(profile.role==="staff"&&profile.location_id) query=query.or("location_id.is.null,location_id.eq."+profile.location_id);
  return must(await query.order("name").limit(300)) as Profile[];
}

export async function inviteTeam(
  profile:Profile,input:{name:string;email:string;role:"manager"|"staff"|"vendor"|"customer"|"technician";location?:string;customer?:string},
) {
  assertManager(profile);
  if (profile.role !== "owner" && input.role === "manager") throw new AppError("Only an owner can invite a manager.",403);
  if (input.role === "manager" && input.location) throw new AppError("Managers have access to all locations.");
  if (integrationsMode() !== "live") throw new AppError("Team invitations use your configured Supabase mail setup.",409);
  const db = admin();
  if (input.location && (await recordById(db,input.location)).kind !== "location") throw new AppError("Choose a valid location.");
  if (input.role === "customer" && (!input.customer || (await recordById(db,input.customer)).kind !== "customer")) {
    throw new AppError("Choose the contact to link to this account.");
  }
  const url = process.env.APP_URL;
  if (!url) throw new AppError("Configure APP_URL before inviting team members.",503);
  const result = await db.auth.admin.inviteUserByEmail(input.email,{redirectTo:new URL("/auth/callback",url).href,
    data:{display_name:input.name}});
  if (result.error || !result.data.user) throw new AppError("Supabase could not invite this address. Check the project’s auth settings.",502);
  must(await db.from("app_profiles").insert({id:result.data.user.id,name:input.name,role:input.role,
    location_id:input.location ?? null,customer_id:input.role === "customer" ? input.customer : null}));
  return {status:"invited"};
}

function detectFile(bytes:Uint8Array) {
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (Buffer.from(bytes.subarray(0,8)).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return "image/png";
  if (Buffer.from(bytes.subarray(0,4)).toString() === "RIFF" && Buffer.from(bytes.subarray(8,12)).toString() === "WEBP") return "image/webp";
  if (Buffer.from(bytes.subarray(0,5)).toString() === "%PDF-") return "application/pdf";
  return "";
}

export async function uploadFile(file:File,id:string|undefined,profile:Profile|undefined,token?:string) {
  if (!file.size || file.size > 4*1024*1024) throw new AppError("Choose a file smaller than 4 MB.");
  const db = admin();
  let row:AppRecord;
  if (token) {
    row = await portalRecord(db,token);
    if (row.kind !== "ticket" || !["new","triaged","scheduled","in_progress"].includes(row.status)) {
      throw new AppError("This request is closed to photo uploads.",403);
    }
  } else {
    if (!id || !profile || !isOperator(profile) && profile.role !== "technician") throw new AppError("You do not have upload access.",403);
    row = await recordById(db,id);
    assertReader(profile,row);
    if(profile.role==="technician" && !["scheduled","in_progress"].includes(row.status)) throw new AppError("Use an active assigned job.",403);
  }
  const existing = must(await db.from("app_files").select("id").eq("record_id",row.id).limit(20));
  if ((existing?.length ?? 0) >= 20) throw new AppError("This item already has 20 attachments.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = detectFile(bytes);
  if (!mime || token && mime === "application/pdf") throw new AppError("Use a JPEG, PNG, or WebP photo." + (token ? "" : " PDF is also supported."));
  const key = row.id + "/" + randomUUID();
  const filename = file.name.replace(/[^a-zA-Z0-9._ -]/g,"_").slice(0,120) || "attachment";
  must(await db.storage.from("app-files").upload(key,bytes,{contentType:mime,upsert:false}));
  const result = await db.rpc("app_register_home_attachment",{p_record:row.id,p_path:key,p_filename:filename,p_mime:mime});
  if (result.error) await db.storage.from("app-files").remove([key]);
  return {id:must(result) as string};
}

export async function fileDownload(profile:Profile,id:string) {
  const db = admin();
  const file = must(await db.from("app_files").select("record_id,path,filename").eq("id",id).maybeSingle()) as
    {record_id:string;path:string;filename:string}|null;
  if (!file || profile.role === "customer") throw new AppError("File not found.",404);
  assertReader(profile,await recordById(db,file.record_id));
  const {signedUrl} = first(must(await db.storage.from("app-files").createSignedUrl(file.path,90,{download:file.filename})));
  return signedUrl;
}

export async function exportRecords(kind:string,profile:Profile) {
  assertOperator(profile);
  const entity = entityFor(kind);
  const db = admin();
  const columns = entity.fields.map(({key}) => key);
  const lines = [["title","status",...columns].map(csvCell).join(",")];
  for (let index=0;index<10000;index+=500) {
    let query = db.from("app_records").select("*").eq("kind",kind).order("id").range(index,index+499);
    if (profile.role === "staff" && profile.location_id) {
      query = query.or("location_id.eq."+profile.location_id+",id.eq."+profile.location_id);
    }
    const records = must(await query) as AppRecord[];
    for (const row of records.filter((record) => canView(profile,record) || record.id === profile.location_id)) {
      lines.push([row.title,row.status,...entity.fields.map((field) => fieldToDraft(field,row.data[field.key]))].map(csvCell).join(","));
    }
    if (records.length < 500) break;
    if (index === 9500) throw new AppError("This type has more than 10,000 records. Export it from the database instead.");
  }
  return lines.join("\r\n");
}

export async function importRecords(kind:string,source:string,preview:boolean,profile:Profile) {
  assertOperator(profile);
  const entity = entityFor(kind);
  const db = admin();
  const rows = readCsv(source);
  const outcome = [];
  for (const [index,row] of rows.entries()) {
    try {
      const data:Record<string,unknown> = row.custom_values?{custom_values:row.custom_values}:{};
      for (const field of entity.fields) {
        const raw = row[field.key];
        if (raw === undefined || raw === "") continue;
        const value = raw.startsWith("'") && /^[=+\-@]/.test(raw.slice(1)) ? raw.slice(1) : raw;
        data[field.key] = field.type === "lines" || field.type === "references" ? JSON.parse(value) as unknown : value;
      }
      const key = stableUuid("import:"+definition.slug+":"+kind+":"+(profile.location_id ?? "*")+":"+(row.import_key || JSON.stringify(row)));
      const exists = must(await db.from("app_records").select("id").eq("id",key).maybeSingle());
      if (exists) {
        outcome.push({row:index+2,title:row.title,status:"already imported"});
        continue;
      }
      let stage=row.status||undefined;
      if(stage && !entity.states.includes(stage)) {
        const match=must(await db.from("app_records").select("data").eq("kind","status_label").eq("status","active")
          .eq("data->>target",kind).eq("title",stage).limit(1))?.[0];
        stage=match?stringValue(match.data.stage):stage;
      }
      const draft = parse(draftSchema,{id:key,kind,title:row.title,status:stage,data});
      const prepared = await prepareRecord(db,draft,undefined,profile);
      if (!preview) await writePrepared(db,prepared,profile,{origin:"csv"});
      outcome.push({row:index+2,title:draft.title,status:preview ? "ready" : "imported"});
    } catch (error) {
      outcome.push({row:index+2,title:row.title,status:"error",detail:error instanceof AppError ? error.message : "Check the CSV values."});
    }
  }
  return outcome;
}

export async function processScheduledRecords() {
  const db = admin();
  const now = new Date();
  const expired = must(await db.from("app_records").select("*").lte("hold_until",now.toISOString()).limit(25)) as AppRecord[];
  for (const row of expired) {
    if (!entityFor(row.kind).states.includes("expired")) continue;
    const next = await prepareRecord(db,{kind:row.kind,title:row.title,version:row.version,status:"expired"},row);
    try { await writePrepared(db,next,undefined,{origin:"schedule"}); }
    catch (error) { if (!(error instanceof AppError && error.code === "STALE")) throw error; }
  }

  let visits=0,aged=0,reminders=0;
  if(definition.slug==="home-service-ops") {
    const plans=must(await db.rpc("app_due_service_plans",{p_limit:20})) as AppRecord[];
    const conversion=entityFor("plan").conversion![0];
    const target=entityFor(conversion.target);
    for(const row of plans) {
      const due=stringValue(row.data.next_due);
      try {
        const next=await prepareRecord(db,{kind:target.key,title:(row.title+" · "+due).slice(0,180),
          data:Object.fromEntries(Object.entries(conversion.copy).map(([destination,source])=>[
            destination,copiedValue(target,destination,source==="$id"?row.id:row.data[source]),
          ]))});
        const saved=await writePrepared(db,next,undefined,{origin:"recurring",plan_id:row.id,plan_due:due,plan_version:row.version});
        if(saved.id===next.row.id)visits++;
      } catch(error) {
        if(!(error instanceof AppError&&error.code==="STALE"))console.warn("Could not prepare recurring visit");
      }
    }
    aged=must(await db.rpc("app_age_home_invoices",{p_limit:200})) as number;
    const due=must(await db.rpc("app_due_invoice_reminders",{p_limit:30})) as {record_id:string;reminder_date:string}[];
    for(const next of due) {
      try {
        const row=await recordById(db,next.record_id);
        if(!["open","overdue"].includes(row.status)||!row.customer_id||row.data.payment_status==="needs_review"||
          row.amount_cents<=numberValue(row.data.paid_cents))continue;
        const dueOn=stringValue(row.data.due_on);
        const days=(Date.parse(localInput(now.toISOString(),stringValue(row.data.timezone)||"America/Los_Angeles").slice(0,10))-Date.parse(dueOn))/86400000;
        if(!Number.isFinite(days)||days<0||new Date(Date.parse(dueOn)+(days>=7?7:0)*86400000).toISOString().slice(0,10)!==next.reminder_date)continue;
        const result=await queueMessage(row,{channel:"email",subject:"Invoice reminder",body:"A balance is due on "+row.title+".",
          link:true,dedup:"invoice:"+row.id+":"+next.reminder_date,guard:{collect_invoice:true,due_on:row.data.due_on??null}});
        if(result.status==="queued")reminders++;
      } catch {console.warn("Could not queue invoice reminder");}
    }
  }
  return {expired:expired.length,visits,aged,reminders};
}

export async function publishUpdates(row:AppRecord,previous:AppRecord|undefined) {
  const eventKinds = definition.slug === "tenant-maintenance" ? ["ticket"] : ["event","job","reservation","enrollment"];
  const scheduleChanged=!!previous&&row.kind==="job"&&row.status==="scheduled"&&
    (previous.starts_at!==row.starts_at||previous.ends_at!==row.ends_at||
    previous.data.arrival_from!==row.data.arrival_from||previous.data.arrival_to!==row.data.arrival_to);
  if ((previous?.status !== row.status||scheduleChanged) && row.customer_id && eventKinds.includes(row.kind)) {
    try { await queueUpdate(row,scheduleChanged?"schedule":"status"); }
    catch (error) {
      console.warn("Could not queue status notification", {name:error instanceof Error ? error.name : "unknown"});
    }
  }
}

export async function shareRecord(profile:Profile,id:string) {
  return createPortalLink(profile,id);
}
