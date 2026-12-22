import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import type { Intake, AppRecord, FieldValue, MessageRow, Profile, PublicOffer, PortalView, RecordData } from "./model";
import { labelFor, numberValue, stringValue } from "./model";
import { admin, first, must, type AdminClient } from "./database";
import { assertOperator, assertReader, assertReferenceAccess, copiedValue, definition, entityFor, prepareRecord, recordById, writePrepared } from "./records";
import { AppError, e164, localInput, type IntakeInput } from "./validation";
import { allowedPayments } from "./payment-rules";

export const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
export const newToken = () => randomBytes(32).toString("base64url");

function linkSecret() {
  const secret = process.env.APP_LINK_SECRET;
  if (!secret || secret.length < 32) throw new AppError("Configure APP_LINK_SECRET with at least 32 random characters.",503,"CONFIG");
  return secret;
}

export function modeFor(key: string) {
  const mode = definition.intake.find((item) => item.key === key);
  if (!mode) throw new AppError("This form is not available.",404,"NOT_FOUND");
  return mode;
}

function publicRow(row: AppRecord, mode: Intake) {
  return row.kind === mode.catalog && ["open","active"].includes(row.status) && row.data.public === true &&
    (!mode.futureOnly || !!row.starts_at && Date.parse(row.starts_at) > Date.now());
}

export async function publicCatalog() {
  const db = admin();
  const catalog: Record<string,PublicOffer[]> = {};
  for (const mode of definition.intake) {
    if (!mode.catalog) continue;
    let query = db.from("app_records").select("*").eq("kind",mode.catalog).eq("data->>public","true")
      .in("status",["open","active"]).order("starts_at",{ascending:true,nullsFirst:false}).limit(250);
    if (mode.futureOnly) query = query.gt("starts_at",new Date().toISOString());
    const rows = must(await query) as AppRecord[];
    catalog[mode.key] = rows.map((row) => ({
      id:row.id,title:row.title,starts_at:row.starts_at,ends_at:row.ends_at,description:stringValue(row.data.description) || null,
      amount_cents:row.amount_cents,detail:Object.fromEntries(
        [...mode.catalogFields ?? [],"activity","timezone"].filter((key) => row.data[key] !== undefined).map((key) => [key,row.data[key]]),
      ),
    }));
  }
  const options: {id:string; kind:string; activity:string; title:string; amount:number}[] = [];
  if (definition.slug === "tour-booking") {
    const rows = must(await db.from("app_records").select("*").in("kind",["ticket_tier","addon"])
      .eq("status","active").eq("data->>public","true").limit(400)) as AppRecord[];
    options.push(...rows.map((row) => ({
      id:row.id,kind:row.kind,title:row.title,activity:stringValue(row.data.activity),amount:row.amount_cents,
    })));
  }
  return {catalog,options};
}

export async function portalRecord(db: AdminClient, token: string) {
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) throw new AppError("This link is missing or expired.",404,"NOT_FOUND");
  const rows = must(await db.rpc("app_portal_record",{p_hash:tokenHash(token)})) as AppRecord[];
  if (!rows.length) throw new AppError("This link is missing or expired. Ask the business for a new link.",404,"NOT_FOUND");
  return rows[0];
}

export async function recipientCurrent(db:AdminClient,row:Pick<MessageRow,"record_id"|"recipient_customer_id"|"record_generation"|"contact_generation"|"portal_expires_at">) {
  if(!row.recipient_customer_id || !row.record_generation || !row.contact_generation ||
    row.portal_expires_at && Date.parse(row.portal_expires_at)<=Date.now()) return false;
  return must(await db.rpc("app_recipient_current",{p_record:row.record_id,p_customer:row.recipient_customer_id,
    p_generation:row.record_generation,p_contact_generation:row.contact_generation}))===true;
}

export async function createPortalLink(profile: Profile, id: string) {
  assertOperator(profile);
  const db = admin();
  const row = await recordById(db,id);
  assertReader(profile,row);
  if (entityFor(row.kind).section !== "operations") throw new AppError("Choose a workflow record to share.");
  if (!row.customer_id) throw new AppError("Add a customer before sharing this record.");
  const contact=await recordById(db,row.customer_id);
  await assertReferenceAccess(db,profile,contact);
  const token = newToken();
  const expires = new Date(Date.now() + 30*86400000).toISOString();
  must(await db.from("app_portal_links").insert({token_hash:tokenHash(token),record_id:row.id,expires_at:expires,
    recipient_customer_id:contact.id,record_generation:row.access_generation,contact_generation:contact.access_generation}));
  return {url:"/portal/" + token,expires};
}

function inputValue(value: unknown): FieldValue {
  if (typeof value === "number" || typeof value === "string" || typeof value === "boolean" || Array.isArray(value)) return value as FieldValue;
  return null;
}

export async function submitIntake(input: IntakeInput) {
  const mode = modeFor(input.mode);
  if ((!mode.catalog && input.offer) || (mode.catalog && !input.offer)) {
    throw new AppError("Choose an available option for this request.");
  }
  if(Object.keys(input.data).some(key=>!mode.fields.includes(key)) || input.passToken&&!mode.pass)
    throw new AppError("This form contains an unsupported field.");
  const data=Object.fromEntries(mode.fields.filter(key=>input.data[key]!==undefined)
    .map(key=>[key,typeof input.data[key]==="string"?input.data[key].trim():input.data[key]]));
  if(mode.kind==="request") {
    if(!stringValue(data.address)) throw new AppError("Enter the service address.");
    if(mode.key==="request"&&!stringValue(data.notes)) throw new AppError("Describe the work you need quoted.");
    if(mode.key==="service"&&!!data.starts_at!==!!data.ends_at) throw new AppError("Enter both requested visit times or leave both blank.");
  }
  const phone = input.phone ? e164(input.phone) : "";
  if (input.phone && !phone) throw new AppError("Enter a valid phone number with country code.");
  if (input.smsConsent && !phone) throw new AppError("Enter a mobile number to receive text updates.");
  const db = admin();
  const entity = entityFor(mode.kind);
  const requestDigest=createHmac("sha256",linkSecret()).update(JSON.stringify([input.mode,input.offer??null,input.name,input.email,phone,
    input.smsConsent,input.title??null,input.waitlist,input.passToken??null,data])).digest("hex");
  const fingerprint = createHmac("sha256",linkSecret()).update(input.email).digest("hex");
  const token = createHmac("sha256",linkSecret()).update(input.requestId + ":" + fingerprint).digest("base64url");
  const retries=must(await db.rpc("app_intake_retry",{p_key:input.requestId,p_bucket:fingerprint,p_digest:requestDigest,p_hash:tokenHash(token)})) as AppRecord[];
  if(retries.length) return {portal:"/portal/"+token,status:retries[0].status,id:retries[0].id,created:false,row:retries[0]};
  const offer = input.offer ? await recordById(db,input.offer).catch(error=>{
    if(error instanceof AppError&&error.status===404)return null;
    throw error;
  }) : null;
  if (mode.catalog && (!offer || !publicRow(offer,mode))) {
    throw new AppError("Choose an available option from this list.",409,"OFFER");
  }
  if (offer && mode.catalogRef) data[mode.catalogRef] = offer.id;
  if (offer) {
    for (const [destination,source] of Object.entries(mode.copy ?? {})) {
      const value = offer.data[source];
      if (value !== undefined) data[destination] = copiedValue(entity,destination,value);
    }
  }

  if (mode.key === "package" && offer && Number(inputValue(data.guests)) > numberValue(offer.data.guest_capacity)) {
    throw new AppError("This package cannot fit that party size. Send an event inquiry instead.");
  }
  if (mode.kind === "reservation" && offer) {
    const activity = await recordById(db,stringValue(offer.data.activity));
    if (activity.status !== "active") throw new AppError("This activity is no longer available.",409);
    if (activity.data.waiver) {
      const waiver = await recordById(db,stringValue(activity.data.waiver));
      if (waiver.kind === "waiver" && waiver.status === "active") {
        data.waiver_text = waiver.data.body;
        data.waiver_required = waiver.data.required === true;
      }
    }
    if (activity.data.terms) data.guest_notes = [data.guest_notes, activity.data.terms].filter(Boolean).join("\n\n");
    const optionIds = [data.tier,...(Array.isArray(data.addons) ? data.addons : [])]
      .filter((item): item is string => typeof item === "string" && item.length > 0);
    for (const id of optionIds) {
      const item = await recordById(db,id);
      if (item.status !== "active" || item.data.public !== true || item.data.activity !== activity.id) {
        throw new AppError("A selected ticket or add-on is unavailable.");
      }
    }
  }
  if (mode.kind === "pass" && offer?.data.period === "once") {
    data.expires_on = new Date(Date.now() + numberValue(offer.data.duration) * 86400000).toISOString().slice(0,10);
  }
  if (mode.kind === "ticket" && offer?.location_id) {
    const property = await recordById(db,offer.location_id);
    if (data.priority === "Emergency" && (property.data.emergency_notes || property.data.after_hours_phone)) {
      data.public_update = stringValue(property.data.emergency_notes) + (property.data.after_hours_phone
        ? " Call " + stringValue(property.data.after_hours_phone) + "." : "");
    }
    if (!stringValue(data.description)) throw new AppError("Describe the maintenance issue.");
  }

  let status = mode.status;
  if (mode.pass && input.passToken) {
    const pass = await portalRecord(db,input.passToken);
    if (pass.kind !== "pass" || pass.status !== "active" || !pass.customer_id) throw new AppError("This pass is not active.");
    const linked = await recordById(db,pass.customer_id);
    if (stringValue(linked.data.email).toLowerCase() !== input.email) {
      throw new AppError("Use the email on the pass.",403);
    }
    data.pass = pass.id;
    data.customer = pass.customer_id;
    data.amount = "0";
  }
  if (mode.kind === "enrollment" && offer && !data.pass && offer.amount_cents > 0) status = "payment_due";
  if (mode.kind === "pass" && offer?.amount_cents === 0) status = "active";
  const rawTitle = input.title || (offer ? (mode.title ?? entity.label) + " · " + offer.title : entity.label + " from " + input.name);
  const title = rawTitle.slice(0,180);

  let created=false;
  const run = async (nextStatus: string) => {
    const prepared = await prepareRecord(db,{id:randomUUID(),kind:mode.kind,title,status:nextStatus,data});
    if(mode.key==="service"&&prepared.row.starts_at&&(!prepared.row.ends_at||prepared.row.ends_at<=prepared.row.starts_at))
      throw new AppError("Enter the requested visit times in order.");
    const saved=first(must(await db.rpc("app_create_intake",{
      p_key:input.requestId,p_bucket:fingerprint,p_contact:{name:input.name,email:input.email,phone,sms_consent:input.smsConsent,request_digest:requestDigest},
      p_row:prepared.row,p_resources:prepared.resources,p_quantity:prepared.quantity,p_credit:prepared.credit,
      p_token_hash:tokenHash(token),p_token_expires:new Date(Date.now()+30*86400000).toISOString(),
    })) as AppRecord | AppRecord[]);
    created=saved.id===prepared.row.id;
    return saved;
  };
  let row: AppRecord;
  try {
    row = await run(status);
  } catch (error) {
    if (mode.waitlist && input.waitlist && error instanceof AppError && error.code === "CAPACITY") {
      row = await run("waitlisted");
    } else throw error;
  }
  return {portal:"/portal/"+token,status:row.status,id:row.id,created,row};
}

export async function portalView(db: AdminClient, row: AppRecord, now=new Date()): Promise<PortalView> {
  const entity = entityFor(row.kind);
  const expired = row.hold_until && Date.parse(row.hold_until) <= now.getTime();
  const data: RecordData = {};
  for (const key of entity.expose ?? []) {
    let value = row.data[key];
    const field = entity.fields.find((item) => item.key === key);
    if(key==="service"&&row.kind==="estimate"&&typeof row.data.signed_service_label==="string")value=row.data.signed_service_label;
    else if (field?.type === "reference" && typeof value === "string") {
      const record = await recordById(db,value).catch(() => null);
      value = record?.title ?? null;
    }
    if (field?.type === "references" && Array.isArray(value)) {
      const titles = await Promise.all(value.filter((id):id is string => typeof id === "string")
        .map((id) => recordById(db,id).then((link) => link.title).catch(() => "")));
      value = titles.filter(Boolean);
    }
    data[key] = value ?? null;
  }
  if(row.kind==="estimate") {
    for(const key of ["document_number","document_sender","document_terms","document_footer"]) data[key]=row.data[key]??null;
  }
  data.timezone = row.data.timezone ?? null;
  data.payment_status = row.data.payment_status ?? null;
  return {
    id:row.id,version:row.version,kind:row.kind,title:row.title,status:expired ? "expired" : row.status,amount_cents:row.amount_cents,
    paid_cents:numberValue(row.data.paid_cents),hold_until:row.hold_until,starts_at:row.starts_at,ends_at:row.ends_at,data,
    signature:stringValue(row.data.signed_name) || undefined,
    reviewDigest:row.kind==="estimate"?createHash("sha256").update(JSON.stringify([row.version,row.title,row.amount_cents,data])).digest("hex"):undefined,
    canAccept:!expired && entity.guestAccept?.from === row.status &&
      (!row.data.valid_until || stringValue(row.data.valid_until) >= localInput(now.toISOString(),stringValue(row.data.timezone)||"America/Los_Angeles").slice(0,10)),
    canCancel:!expired && !!entity.guestCancel?.includes(row.status),
    canMessage:["reservation","ticket","event","inquiry","request","enrollment"].includes(row.kind) &&
      !["cancelled","refunded","closed","completed","expired","archived","declined"].includes(row.status),
    canWaive:row.kind === "reservation" && ["pending","confirmed"].includes(row.status) &&
      !!row.data.waiver_text && !row.data.waiver_signed && !expired,
    payments:expired ? [] : allowedPayments(entity,row).map(({purpose,label,amount}) => ({purpose,label,amount})),
  };
}

export async function portalAction(token: string, command: "accept"|"cancel"|"waiver"|"message", text: string, version?:number, agreement?:boolean, request?:string, reviewDigest?:string) {
  const db = admin();
  const row = await portalRecord(db,token);
  const entity = entityFor(row.kind);
  const view = await portalView(db,row);
  const portal_hash=tokenHash(token);
  if(command==="accept" || command==="waiver") {
    if(version!==row.version) throw new AppError("This item changed. Review the current terms before signing.",409,"STALE");
    if(agreement!==true) throw new AppError("Confirm that you agree to the displayed terms.");
    if(command==="accept"&&row.kind==="estimate"&&(!reviewDigest||reviewDigest!==view.reviewDigest))
      throw new AppError("The displayed terms changed. Review the current estimate before signing.",409,"STALE");
  }
  if (command === "message" && view.canMessage && text.trim()) {
    if (row.kind === "reservation") {
      const prepared = await prepareRecord(db,{kind:"change_request",title:"Guest change · " + row.title.slice(0,150),
        data:{reservation:row.id,customer:row.customer_id,location:row.location_id,details:text}});
      await writePrepared(db,prepared,undefined,{origin:"guest"});
    } else {
      must(await db.rpc("app_guest_message",{p_hash:portal_hash,p_record:row.id,p_text:text,p_request:request??null}));
    }
    return {message:"Your message was shared."};
  }
  if (command === "accept" && view.canAccept && text.trim()) {
    const prepared = await prepareRecord(db,{kind:row.kind,title:row.title,
      status:entity.guestAccept!.to,version:row.version},row);
    prepared.row.data.signed_name = text;
    prepared.row.data.signed_at = new Date().toISOString();
    prepared.row.data.signed_version = row.version;
    prepared.row.data.signed_agreement = true;
    if(row.kind==="estimate") {
      prepared.row.data.signed_review_digest=view.reviewDigest!;
      prepared.row.data.signed_service_label=stringValue(view.data.service)||null;
      if(row.customer_id) {
        const contact=await recordById(db,row.customer_id);
        prepared.row.data.signed_customer_id=contact.id;
        prepared.row.data.signed_customer_name=contact.title;
        prepared.row.data.signed_contact_generation=contact.access_generation??null;
      }
    }
    await writePrepared(db,prepared,undefined,{origin:"guest",signature:text,signed_version:row.version,portal_hash});
    return {message:labelFor(entity.guestAccept!.to) + "."};
  }
  if (command === "waiver" && view.canWaive && text.trim()) {
    const prepared = await prepareRecord(db,{kind:row.kind,title:row.title,version:row.version,
      data:{waiver_signed:true}},row);
    prepared.row.data.waiver_name = text;
    prepared.row.data.waiver_at = new Date().toISOString();
    await writePrepared(db,prepared,undefined,{origin:"guest",waiver:text,portal_hash});
    return {message:"Waiver recorded."};
  }
  if (command === "cancel" && view.canCancel) {
    const status = entity.states.includes("cancelled") ? "cancelled" : "archived";
    const prepared = await prepareRecord(db,{kind:row.kind,title:row.title,status,version:row.version},row);
    await writePrepared(db,prepared,undefined,{origin:"guest",note:text,portal_hash});
    return {message:"Cancellation recorded. Any refund will be handled by the business."};
  }
  throw new AppError("This action is no longer available.",409,"STATUS");
}
