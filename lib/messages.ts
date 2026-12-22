import { createHash } from "node:crypto";
import { collectDocument } from "./document-snapshot";
import { z } from "zod";
import { admin, appOrigin, integrationsMode, must } from "./database";
import { newToken, recipientCurrent, tokenHash } from "./intake";
import type { AppRecord, MessageRow, Profile, RecordData } from "./model";
import { labelFor, numberValue, stringValue } from "./model";
import { assertManager, assertOperator, assertReader, assertReferenceAccess, definition, recordById } from "./records";
import { isTwilioMessageSid, prepareTwilioSms, readTwilioWebhook, smsBodyLimit, submitTwilioSms, twilioInboundMessageTime, twilioXml, unconfirmedSmsNote } from "./twilio";
import { AppError, e164, parse, uuid, validSmsConsent } from "./validation";

export async function queueMessage(
  row: AppRecord,
  input: {channel:"email"|"sms";subject:string;body:string;due?:string;link?:boolean;dedup?:string;guard?:RecordData},
  profile?:Profile,
) {
  if (profile) {
    assertOperator(profile);
    assertReader(profile,row);
  }
  const db = admin();
  if (!row.customer_id) throw new AppError("Add a customer to send a message.");
  const contact = await recordById(db,row.customer_id);
  if(profile) await assertReferenceAccess(db,profile,contact);
  const email = stringValue(contact.data.email);
  const phone = e164(stringValue(contact.data.phone));
  const recipient = input.channel === "email" ? email : phone;
  if (!recipient) throw new AppError("This contact has no " + (input.channel === "email" ? "email." : "mobile number."));
  if (input.channel === "sms") {
    if (!validSmsConsent(contact.data)) throw new AppError("Record the customer’s SMS opt-in first.",409,"CONSENT");
    const blocked = must(await db.from("app_sms_opt_out").select("phone").eq("phone",phone).eq("active",true).maybeSingle());
    if (blocked) throw new AppError("This number opted out of SMS.",409,"CONSENT");
  }
  const snapshot=input.channel==="email"?await collectDocument(row,profile):null;
  const cc=snapshot?stringValue(row.data.document_cc):"";
  let suffix = "";
  let issuedToken: string | null = null;
  const expires = new Date(Math.max(Date.now(),input.due?Date.parse(input.due):0) + 30 * 86400000).toISOString();
  const portalToken = input.link ? newToken() : null;
  if (portalToken) {
    suffix += "\n\nView and manage this item: " + appOrigin() + "/portal/" + portalToken;
    if (snapshot) {
      issuedToken = newToken();
      suffix += "\nView the issued document: " + appOrigin() + "/issued/" + issuedToken;
    }
  }
  if (input.channel === "sms") {
    suffix += "\nReply STOP to opt out.";
    if (input.body.length + suffix.length > smsBodyLimit) {
      throw new AppError("SMS can contain up to 1,600 characters including the customer link and opt-out text.");
    }
  }
  const fields = {record_id:row.id,channel:input.channel,recipient,subject:input.subject,body:input.body.slice(0,4000-suffix.length)+suffix,
    due_at:input.due ?? new Date().toISOString(),dedup_key:input.dedup ?? null,
    document_snapshot:snapshot,document_token_hash:issuedToken?tokenHash(issuedToken):null,
    document_expires_at:issuedToken?expires:null,document_cc:z.email().safeParse(cc).success && cc!==recipient?cc:null,
    recipient_customer_id:contact.id,record_generation:row.access_generation,contact_generation:contact.access_generation,
    portal_expires_at:portalToken?expires:null,workflow_guard:input.guard??null,request_digest:createHash("sha256").update(JSON.stringify(
      [row.id,input.channel,input.subject,input.body,input.due??null,!!input.link])).digest("hex")};
  const queued=must(await db.rpc("app_enqueue_customer_message",{p_message:fields,p_portal_hash:portalToken?tokenHash(portalToken):null}));
  return {status:queued?"queued":"already_queued"};
}

export async function queueUpdate(row:AppRecord,reason:string,dedup?:string) {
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
    dedup:dedup??"status:"+row.id+":"+row.version+":"+reason,
    guard:row.kind==="job"?{status:row.status,starts_at:row.starts_at,ends_at:row.ends_at,
      arrival_from:row.data.arrival_from??null,arrival_to:row.data.arrival_to??null}:undefined,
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

type Delivery = {
  status: "sent" | "suppressed" | "simulated" | "retry" | "failed" | "unconfirmed";
  id: string | null;
  error?: string | null;
  expectedStatus?: "unconfirmed";
};

async function deliver(job: MessageRow): Promise<Delivery | null> {
  const db = admin();
  if(!await recipientCurrent(db,job)) return {status:"suppressed",id:null,error:"Recipient authorization or link validity changed."};
  if(job.workflow_guard) {
    const item=await recordById(db,job.record_id);
    const invoiceEligible=item.kind==="invoice"&&["open","overdue"].includes(item.status)&&
      item.amount_cents>numberValue(item.data.paid_cents)&&item.data.payment_status!=="needs_review";
    if(Object.entries(job.workflow_guard).some(([key,value])=>
      (key==="collect_invoice"?invoiceEligible:key==="status"?item.status:key==="starts_at"?item.starts_at:key==="ends_at"?item.ends_at:item.data[key]??null)!==value))
      return {status:"suppressed",id:null,error:"The record changed before delivery."};
  }
  const contact=await recordById(db,job.recipient_customer_id!);
  const current=job.channel==="sms"?e164(stringValue(contact.data.phone)):stringValue(contact.data.email);
  if(current!==job.recipient) return {status:"suppressed",id:null,error:"The contact destination changed."};
  if (job.channel === "sms") {
    const blocked = must(await db.from("app_sms_opt_out").select("phone").eq("phone",job.recipient).eq("active",true).maybeSingle());
    if (blocked || !validSmsConsent(contact.data)) {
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
    if(job.submitted_at&&Date.now()-Date.parse(job.submitted_at)>=23*60*60*1000)
      return {status:"unconfirmed",id:null,error:"Review the previous delivery before resending."};
    const reserved=must(await db.from("app_messages").update({submitted_at:job.submitted_at??new Date().toISOString()})
      .eq("id",job.id).eq("status","sending").eq("attempts",job.attempts).select("id").maybeSingle());
    if(!reserved)return null;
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
  const message = prepareTwilioSms(job);
  // Reserve the provider submission before sending. A network failure can leave
  // acceptance unknown, and a second submission could send a duplicate text.
  const reserved = must(await db.from("app_messages").update({
    status: "unconfirmed", leased_at: null, last_error: unconfirmedSmsNote,submitted_at:new Date().toISOString(),
  }).eq("id", job.id).eq("status", "sending").eq("attempts", job.attempts).select("id").maybeSingle());
  if (!reserved) return null;
  return { ...await submitTwilioSms(message), expectedStatus: "unconfirmed" };
}

export async function processMessages() {
  const db = admin();
  const jobs = must(await db.rpc("app_claim_messages", { p_limit: 12 })) as MessageRow[];
  let processed = 0;
  await Promise.all(jobs.map(async (job) => {
    const retryAt = new Date(Date.now() + 2 ** job.attempts * 60000).toISOString();
    try {
      const delivery = await deliver(job);
      if (!delivery) return;
      const retry = delivery.status === "retry" && job.attempts < 5;
      must(await db.from("app_messages").update({
        status: delivery.status === "retry" && !retry ? "failed" : delivery.status,
        provider_id: delivery.id,
        last_error: delivery.error ?? null,
        leased_at: null,
        ...(retry ? { due_at: retryAt } : {}),
      }).eq("id", job.id).eq("attempts", job.attempts).eq("status", delivery.expectedStatus ?? "sending"));
      processed++;
    } catch (error) {
      const reason = error instanceof AppError ? error.message : "The provider could not be reached.";
      must(await db.from("app_messages").update({
        status: job.attempts >= 5 ? (job.channel==="email"&&(!(error instanceof AppError)||error.code==="PROVIDER")?"unconfirmed":"failed") : "retry",
        due_at: retryAt,
        last_error: reason,
        leased_at: null,
      }).eq("id", job.id).eq("attempts", job.attempts).eq("status", "sending"));
    }
  }));
  return { processed, claimed: jobs.length };
}

export async function handleTwilioSms(request: Request) {
  const { fields, phone: line } = await readTwilioWebhook(request);
  if (fields.To !== line || !isTwilioMessageSid(fields.MessageSid)) {
    throw new AppError("Unexpected Twilio inbound message.", 400);
  }

  const phone = e164(fields.From ?? "");
  const body = fields.Body ?? "";
  if (!phone) return twilioXml("<Response/>");
  const optedOut = fields.OptOutType === "STOP" || /^(STOP|STOPALL|UNSUBSCRIBE|CANCEL|END|QUIT|REVOKE|OPTOUT)$/i.test(body.trim());
  const optedBackIn = !optedOut && fields.OptOutType === "START";
  if (!body.trim() && !optedOut && !optedBackIn) return twilioXml("<Response/>");

  const db = admin();
  if (optedOut || optedBackIn) {
    const occurredAt = await twilioInboundMessageTime(fields.MessageSid, phone);
    if (optedBackIn && !occurredAt) {
      throw new AppError("Could not verify the Twilio opt-in. Check the message read permission and retry delivery.", 503, "PROVIDER");
    }
    must(await db.rpc("app_apply_twilio_sms_consent", {
      p_phone: phone, p_message_sid: fields.MessageSid, p_active: optedOut, p_occurred_at: occurredAt,
    }));
  }
  if (body.trim()) {
    must(await db.rpc("app_route_sms_reply",{p_sid:fields.MessageSid,p_phone:phone,
      p_subject:optedOut?"SMS opt-out":optedBackIn?"SMS re-opt-in":"Text reply",p_body:body.slice(0,smsBodyLimit)}));
  }
  return twilioXml("<Response/>");
}

export async function handleTwilioStatus(request: Request) {
  const { fields, phone, url } = await readTwilioWebhook(request);
  const providerId = fields.MessageSid;
  if (!isTwilioMessageSid(providerId) || (fields.From && fields.From !== phone)) {
    throw new AppError("Unexpected Twilio message status.", 400);
  }
  const jobId = parse(uuid, url.searchParams.get("job"));
  const providerStatus = fields.MessageStatus;
  const failed = ["failed", "undelivered", "canceled"].includes(providerStatus);
  if (!failed && providerStatus !== "sent" && providerStatus !== "delivered") return new Response(null, { status: 204 });

  const code = /^\d{5}$/.test(fields.ErrorCode ?? "") ? " (" + fields.ErrorCode + ")" : "";
  let update = admin().from("app_messages").update({
    provider_id: providerId,
    status: failed ? "failed" : providerStatus,
    leased_at: null,
    last_error: failed ? "Twilio reported " + providerStatus + code + "." : null,
  }).eq("id", jobId).eq("channel", "sms")
    .in("status", providerStatus === "sent" ? ["unconfirmed"] : ["sent", "unconfirmed"])
    .or("provider_id.is.null,provider_id.eq." + providerId);
  if (fields.To) update = update.eq("recipient", fields.To);
  must(await update);
  return new Response(null, { status: 204 });
}


export async function listSmsReview(profile:Profile) {
  assertManager(profile);
  return must(await admin().from("app_sms_inbox").select("provider_sid,phone,subject,body,received_at")
    .is("record_id",null).order("received_at",{ascending:false}).limit(30))??[];
}

export async function resolveSmsReply(profile:Profile,sid:string,record:string) {
  assertManager(profile);
  if(!isTwilioMessageSid(sid)) throw new AppError("Choose a valid reply.");
  must(await admin().rpc("app_attach_sms_reply",{p_sid:sid,p_record:record,p_actor:profile.id}));
  return {status:"resolved"};
}
