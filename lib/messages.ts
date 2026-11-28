import { collectDocument } from "./document-snapshot";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { admin, appOrigin, integrationsMode, must } from "./database";
import { newToken, tokenHash } from "./intake";
import type { AppRecord, MessageRow, Profile } from "./model";
import { labelFor, stringValue } from "./model";
import { assertOperator, assertReader, definition, recordById } from "./records";
import { AppError, e164, parse } from "./validation";

export async function queueMessage(
  row: AppRecord,
  input: {channel:"email"|"sms";subject:string;body:string;due?:string;link?:boolean;dedup?:string},
  profile?:Profile,
) {
  if (profile) {
    assertOperator(profile);
    assertReader(profile,row);
  }
  const db = admin();
  if (!row.customer_id) throw new AppError("Add a customer to send a message.");
  const contact = await recordById(db,row.customer_id);
  const email = stringValue(contact.data.email);
  const phone = e164(stringValue(contact.data.phone));
  const recipient = input.channel === "email" ? email : phone;
  if (!recipient) throw new AppError("This contact has no " + (input.channel === "email" ? "email." : "mobile number."));
  if (input.channel === "sms") {
    if (contact.data.sms_consent !== true) throw new AppError("Record the customer’s SMS opt-in first.",409,"CONSENT");
    const blocked = must(await db.from("app_sms_opt_out").select("phone").eq("phone",phone).maybeSingle());
    if (blocked) throw new AppError("This number opted out of SMS.",409,"CONSENT");
  }
  const snapshot=input.channel==="email"?await collectDocument(row):null;
  const cc=snapshot?stringValue(row.data.document_cc):"";
  let suffix="";
  let issuedToken:string|null=null;
  const expires=new Date(Date.now()+30*86400000).toISOString();
  if (input.link) {
    const token = newToken();
    must(await db.from("app_portal_links").insert({token_hash:tokenHash(token),record_id:row.id,expires_at:expires}));
    suffix += "\n\nView and manage this item: " + appOrigin() + "/portal/" + token;
    if(snapshot) {
      issuedToken=newToken();
      suffix += "\nView the issued document: " + appOrigin() + "/issued/" + issuedToken;
    }
  }
  if (input.channel === "sms") suffix += "\nReply STOP to opt out.";
  const fields = {record_id:row.id,channel:input.channel,recipient,subject:input.subject,body:input.body.slice(0,4000-suffix.length)+suffix,
    due_at:input.due ?? new Date().toISOString(),dedup_key:input.dedup ?? null,
    document_snapshot:snapshot,document_token_hash:issuedToken?tokenHash(issuedToken):null,
    document_expires_at:issuedToken?expires:null,document_cc:z.email().safeParse(cc).success && cc!==recipient?cc:null};
  if (input.dedup) must(await db.from("app_messages").upsert(fields,{onConflict:"dedup_key",ignoreDuplicates:true}));
  else must(await db.from("app_messages").insert(fields));
  return {status:"queued"};
}

export async function queueUpdate(row:AppRecord,reason:string) {
  if (!row.customer_id) return;
  const db = admin();
  const contact = await recordById(db,row.customer_id);
  if (!contact.data.email) return;
  const arrivalFrom=stringValue(row.data.arrival_from);
  const arrivalTo=stringValue(row.data.arrival_to);
  const zone=stringValue(row.data.timezone)||"America/Los_Angeles";
  const date=new Intl.DateTimeFormat("en-US",{dateStyle:"medium",timeStyle:"short",timeZone:zone});
  const arrival=row.kind==="job"&&row.status==="scheduled"&&arrivalFrom&&arrivalTo?
    " Your arrival window is "+date.format(new Date(arrivalFrom))+" to "+date.format(new Date(arrivalTo))+".":"";
  await queueMessage(row,{
    channel:"email",subject:definition.title + " update",
    body:row.title + " is now " + labelFor(row.status).toLowerCase() + "."+arrival,link:true,
    dedup:"status:"+row.id+":"+row.version+":"+reason,
  });
}

export async function queueMaintenanceAlert(row:AppRecord) {
  if (row.kind !== "ticket" || !row.location_id || !["Emergency","Urgent"].includes(stringValue(row.data.priority))) return;
  const db = admin();
  const site = await recordById(db,row.location_id);
  const timezone = stringValue(site.data.timezone) || "America/Los_Angeles";
  const now = new Date();
  const weekday = new Intl.DateTimeFormat("en-US",{timeZone:timezone,weekday:"short"}).format(now);
  const hour = Number(new Intl.DateTimeFormat("en-US",{timeZone:timezone,hour:"numeric",hourCycle:"h23"}).format(now));
  const outsideHours = ["Sat","Sun"].includes(weekday) || hour < 8 || hour >= 18;
  const recipient = stringValue((outsideHours || row.data.priority === "Emergency")
    ? site.data.after_hours_email || site.data.email : site.data.email);
  if (!recipient) return;
  must(await db.from("app_messages").upsert({
    record_id:row.id,channel:"email",recipient,subject:row.data.priority + " maintenance request",
    body:row.title + " at " + site.title + ". Open the maintenance workspace to review it: " +
      appOrigin() + "/workspace?record=" + row.id,
    dedup_key:"alert:"+row.id+":"+row.data.priority,
  },{onConflict:"dedup_key",ignoreDuplicates:true}));
}

async function deliver(job:MessageRow) {
  const db = admin();
  if (job.channel === "sms") {
    const blocked = must(await db.from("app_sms_opt_out").select("phone").eq("phone",job.recipient).maybeSingle());
    const record = await recordById(db,job.record_id);
    const contact = record.customer_id && await recordById(db,record.customer_id);
    if (blocked || !contact || contact.data.sms_consent !== true || e164(stringValue(contact.data.phone)) !== job.recipient) {
      return {status:"suppressed",id:null};
    }
  }
  const mode = integrationsMode();
  if (mode === "demo") return {status:"simulated",id:"local-"+job.id};
  if (mode !== "live") return {status:"suppressed",id:null};
  if (job.channel === "email") {
    const key = process.env.RESEND_API_KEY;
    const from = process.env.RESEND_FROM;
    if (!key || !from) throw new AppError("Configure Resend before sending email.",503,"CONFIG");
    const response = await fetch("https://api.resend.com/emails",{
      method:"POST",headers:{"Authorization":"Bearer "+key,"Content-Type":"application/json","Idempotency-Key":job.id},
      body:JSON.stringify({from,to:[job.recipient],subject:job.subject,text:job.body,
        ...(job.document_cc?{cc:[job.document_cc]}:{})}),
      signal:AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new AppError("Resend returned status " + response.status + ".",502,"PROVIDER");
    const result = await response.json() as {id?:string};
    return {status:"sent",id:result.id ?? null};
  }
  const key = process.env.LINQ_API_TOKEN;
  const from = process.env.LINQ_FROM_NUMBER;
  if (!key || !from || !e164(from)) throw new AppError("Configure a Linq API number before sending text.",503,"CONFIG");
  const response = await fetch("https://api.linqapp.com/api/partner/v3/chats",{
    method:"POST",headers:{"Authorization":"Bearer "+key,"Content-Type":"application/json"},
    body:JSON.stringify({from:e164(from),to:[job.recipient],
      message:{parts:[{type:"text",value:job.body}],idempotency_key:job.id}}),
    signal:AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new AppError("Linq returned status " + response.status + ".",502,"PROVIDER");
  const result = await response.json() as {message?:{id?:string};chat?:{message?:{id?:string}};message_id?:string};
  return {status:"sent",id:result.message_id ?? result.message?.id ?? result.chat?.message?.id ?? null};
}

export async function processMessages() {
  const db = admin();
  const jobs = must(await db.rpc("app_claim_messages",{p_limit:12})) as MessageRow[];
  let processed = 0;
  await Promise.all(jobs.map(async (job) => {
    try {
      const delivery = await deliver(job);
      must(await db.from("app_messages").update({
        status:delivery.status,provider_id:delivery.id,last_error:null,leased_at:null,
      }).eq("id",job.id).eq("attempts",job.attempts));
      processed++;
    } catch (error) {
      const reason = error instanceof AppError ? error.message : "The provider could not be reached.";
      must(await db.from("app_messages").update({status:job.attempts >= 5 ? "failed" : "retry",
        due_at:new Date(Date.now()+2 ** job.attempts*60000).toISOString(),last_error:reason,leased_at:null,
      }).eq("id",job.id).eq("attempts",job.attempts));
    }
  }));
  return {processed,claimed:jobs.length};
}

function fixedEqual(a:string,b:string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left,right);
}

export function verifyLinq(raw:string,signature:string,timestamp:string,secret:string) {
  const actual = createHmac("sha256",secret).update(timestamp+"."+raw).digest("hex");
  const sec = Number(timestamp);
  if (!Number.isFinite(sec) || Math.abs(Date.now()/1000 - sec) > 300 ||
    !fixedEqual(signature.replace(/^sha256=/,""),actual)) throw new AppError("Invalid Linq signature.",400,"SIGNATURE");
}

const received = z.object({
  event_id:z.string().max(255).optional(),id:z.string().max(255).optional(),
  event_type:z.string().optional(),type:z.string().optional(),
  data:z.object({
    id:z.string().optional(),message_id:z.string().optional(),service:z.string().optional(),
    from:z.union([z.string(),z.object({handle:z.string().optional()})]).optional(),
    sender_handle:z.object({handle:z.string().optional()}).optional(),
    parts:z.array(z.object({type:z.string(),value:z.string().max(4000)})).optional(),
  }),
});

export async function handleLinq(request:Request) {
  const secret = process.env.LINQ_WEBHOOK_SECRET;
  if (!secret) throw new AppError("Configure the Linq signing secret.",503);
  const raw = await request.text();
  if (raw.length > 64000) throw new AppError("Request too large.",413);
  verifyLinq(raw,request.headers.get("x-webhook-signature") ?? "",
    request.headers.get("x-webhook-timestamp") ?? "",secret);
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new AppError("Invalid webhook."); }
  const payload = parse(received,value);
  const type = payload.event_type ?? payload.type;
  const eventId = payload.event_id ?? payload.id ?? (type + ":" + (payload.data.id ?? payload.data.message_id));
  const db = admin();
  if (type === "message.delivered") {
    const providerId = payload.data.message_id ?? payload.data.id;
    if (providerId) must(await db.from("app_messages").update({status:"delivered"})
      .eq("provider_id",providerId).eq("channel","sms").eq("status","sent"));
    return {next:"recorded"};
  }
  if (type !== "message.received") return {next:"ignored"};
  const from = typeof payload.data.from === "string" ? payload.data.from :
    payload.data.from?.handle ?? payload.data.sender_handle?.handle ?? "";
  const phone = e164(from);
  const body = (payload.data.parts ?? []).filter((part) => part.type === "text").map((part) => part.value).join("\n");
  if (!phone || !body) return {next:"ignored"};
  const optedOut = /^(STOP|STOPALL|UNSUBSCRIBE|CANCEL|END|QUIT)$/i.test(body.trim());
  if (optedOut) must(await db.from("app_sms_opt_out").upsert({phone}));
  const match = must(await db.from("app_messages").select("record_id").eq("channel","sms").eq("recipient",phone)
    .in("status",["sent","delivered"]).order("created_at",{ascending:false}).limit(1).maybeSingle()) as {record_id:string}|null;
  if (match) must(await db.from("app_messages").upsert({record_id:match.record_id,channel:"sms",recipient:phone,
    subject:optedOut ? "SMS opt-out" : "Text reply",body:body.slice(0,4000),status:"received",dedup_key:"linq:"+eventId},
    {onConflict:"dedup_key",ignoreDuplicates:true}));
  return {next:optedOut ? "opted_out" : "recorded"};
}
