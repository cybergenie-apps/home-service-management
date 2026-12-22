import { customFields,fieldTargets,updateCustomValues } from "./custom-fields";
import { recoverableConfiguration } from "./configuration";
import { createHash, randomUUID } from "node:crypto";
import { definition as appDefinition } from "./definition";
import { admin, first, must, type AdminClient } from "./database";
import { checkedSteps, checklistTitles } from "./service-checklist";
import type { AppDefinition, AppRecord, Entity, FieldValue, Profile, RecordData, RecordDraft } from "./model";
import { allowedStates, canView, closedStates, isOperator, numberValue, stringValue, valueArray } from "./model";
import { AppError, assertZone, e164, fieldToDraft, normalizeDraft, parse, totalAmount, uuid } from "./validation";

export const definition: AppDefinition = appDefinition;
const entities = new Map(definition.entities.map((entity) => [entity.key, entity]));
export const defaultZone = process.env.APP_TIMEZONE ?? "America/Los_Angeles";

export function entityFor(kind: string): Entity {
  const entity = entities.get(kind);
  if (!entity) throw new AppError("This record type is not supported.",404,"NOT_FOUND");
  return entity;
}

export async function recordById(db: AdminClient, id: string) {
  parse(uuid,id);
  return first(must(await db.from("app_records").select("*").eq("id",id).maybeSingle()) as AppRecord | null);
}

export function assertReader(profile: Profile, record: AppRecord) {
  if (!canView(profile,record) && !(profile.role === "staff" && profile.location_id === record.id && record.kind === "location")) {
    throw new AppError("This record could not be found.",404,"NOT_FOUND");
  }
}

export function assertOperator(profile: Profile) {
  if (!isOperator(profile)) throw new AppError("This action requires a staff account.",403,"ACCESS");
}

export function assertManager(profile: Profile) {
  if (profile.role !== "owner" && profile.role !== "manager") throw new AppError("This action requires a manager.",403,"ACCESS");
}

export async function assertReferenceAccess(db:AdminClient, profile:Profile, record:AppRecord) {
  const location=profile.role==="staff"?profile.location_id:null;
  if(!location || record.location_id===location || record.kind==="location"&&record.id===location) return;
  if(!record.location_id && ["service","technician"].includes(record.kind)) return;
  if(!record.location_id && record.kind==="customer") {
    const related=must(await db.from("app_records").select("id").eq("customer_id",record.id).eq("location_id",location).limit(1));
    if(related?.length) return;
  }
  throw new AppError("Choose records available at your assigned location.",403,"ACCESS");
}

export const vendorFields = new Set(["starts_at","ends_at","resolution"]);
export const vendorStatuses = new Set(["scheduled","in_progress","completed"]);

type Prepared = {
  row: Omit<AppRecord,"created_at"|"updated_at">;
  resources: string[];
  quantity: number;
  credit: string | null;
};

function referenceId(value: unknown) {
  return typeof value === "string" && value ? parse(uuid,value) : null;
}

async function referenceRecords(db: AdminClient, entity: Entity, data: RecordData, profile?:Profile) {
  const linked = entity.fields.flatMap((field) => {
    if (!field.target) return [];
    const ids = field.type === "references" ? valueArray(data[field.key]) : [referenceId(data[field.key])].filter((id):id is string => !!id);
    return ids.map((id) => ({id,kind:field.target!}));
  });
  const ids = [...new Set(linked.map((link) => link.id))];
  if (!ids.length) return new Map<string, AppRecord>();
  const rows = must(await db.from("app_records").select("*").in("id",ids)) as AppRecord[];
  if(profile?.role==="staff" && profile.location_id) {
    for(const row of rows) await assertReferenceAccess(db,profile,row);
  }
  const byId = new Map(rows.map((row) => [row.id,row]));
  if (linked.some(({id,kind}) => byId.get(id)?.kind !== kind)) {
    throw new AppError("A selected item is missing or is the wrong type.");
  }
  return byId;
}

async function timezoneFor(db: AdminClient, entity: Entity, draft: RecordDraft, previous?: AppRecord) {
  const location = referenceId(draft.data?.location ?? previous?.data.location);
  if (location) {
    const row = await recordById(db,location);
    if (row.kind !== "location") throw new AppError("Select a valid location.");
    return assertZone(stringValue(row.data.timezone) || defaultZone);
  }
  const reserve = entity.reserve;
  const occurrence = reserve?.occurrence && referenceId(draft.data?.[reserve.occurrence] ?? previous?.data[reserve.occurrence]);
  if (occurrence) {
    const row = await recordById(db,occurrence);
    return assertZone(stringValue(row.data.timezone) || defaultZone);
  }
  return assertZone(stringValue(previous?.data.timezone) || defaultZone);
}

function validScheduledTime(start: string | null, end: string | null) {
  if (!start || !end || Date.parse(end) <= Date.parse(start)) {
    throw new AppError("Enter a start and an end time in the correct order.");
  }
}

async function tourPrice(db: AdminClient, data: RecordData, departure: AppRecord, refs: Map<string,AppRecord>) {
  const activityId = stringValue(departure.data.activity);
  const tier = refs.get(stringValue(data.tier));
  const addons = valueArray(data.addons).map((id) => refs.get(id)!);
  if ([tier,...addons].some((item) => item && (item.status !== "active" || item.data.activity !== activityId))) {
    throw new AppError("Select ticket tiers and add-ons for this activity.");
  }
  const perPerson = tier ? numberValue(tier.data.amount) : numberValue(departure.data.amount);
  const qty = numberValue(data.quantity);
  const subtotal = perPerson * qty + addons.reduce((sum,item) => sum + numberValue(item.data.amount),0);
  const code = stringValue(data.coupon).trim().toUpperCase();
  if (code) {
    const candidates = must(await db.from("app_records").select("*").eq("kind","coupon")
      .eq("status","active").eq("data->>code",code).limit(20)) as AppRecord[];
    const today = new Date().toISOString().slice(0,10);
    const coupon = candidates.find((item) => (!item.data.activity || item.data.activity === activityId) &&
      (!item.data.expires_on || stringValue(item.data.expires_on) >= today));
    if (!coupon) throw new AppError("This coupon is unavailable for the departure.");
    data.discount = Math.round(subtotal * numberValue(coupon.data.percent) / 100) + numberValue(coupon.data.amount);
  }
  data.tax_percent = numberValue(departure.data.tax_percent);
  data.fees = numberValue(departure.data.fees);
  return totalAmount(data,subtotal);
}

function selectedResources(data: RecordData, key?: string) {
  if (!key) return [];
  const single = data[key];
  return typeof single === "string" ? [single] : valueArray(single);
}

export async function prepareRecord(
  db: AdminClient,
  draft: RecordDraft,
  previous?: AppRecord,
  profile?: Profile,
): Promise<Prepared> {
  if(profile && previous) assertReader(profile,previous);
  const entity = entityFor(draft.kind);
  const status = draft.status ?? previous?.status ?? entity.states[0];
  if (!entity.states.includes(status) || (previous && !allowedStates(entity,previous.status).includes(status))) {
    throw new AppError("This status change is not available.",409,"STATUS");
  }
  if (profile) {
    if (profile.role==="technician") {
      const fields=new Set(["checked_steps","completion","notes"]);
      if (!previous || previous.kind!=="job" || previous.assignee_id!==profile.id ||
        Object.keys(draft.data??{}).some(key=>!fields.has(key)) || draft.title!==previous.title ||
        !["scheduled","in_progress","completed"].includes(status)) throw new AppError("Use an assigned job to update field work.",403,"ACCESS");
    } else if (profile.role === "vendor") {
      if (!previous || previous.kind !== "ticket" || !vendorStatuses.has(status) ||
        Object.keys(draft.data ?? {}).some((key) => !vendorFields.has(key)) || draft.title !== previous.title) {
        throw new AppError("Vendors can update scheduling and completion on assigned work orders.",403,"ACCESS");
      }
    } else assertOperator(profile);
    if(["document_settings","custom_field","status_label"].includes(entity.key))assertManager(profile);
    if (entity.key === "ticket" && previous?.status !== status && status === "approved") assertManager(profile);
  }
  if (profile && previous?.kind === "pass" && previous.status !== status && ["active","paused","ended"].includes(status)) {
    const subscription = must(await db.from("app_payments").select("id").eq("record_id",previous.id)
      .not("provider_subscription","is",null).eq("status","paid").limit(1));
    if (subscription?.length) throw new AppError("Use the subscription controls for a Stripe-managed membership.",409,"PAYMENT");
  }
  const input: RecordDraft = { ...draft, data: { ...draft.data } };
  const profileLocation = profile?.role === "staff" && profile.location_id;
  if(profileLocation && input.data?.location && input.data.location!==profileLocation) {
    throw new AppError("Choose your assigned location.",403,"ACCESS");
  }
  if (profileLocation && !previous && entity.fields.some((field) => field.key === "location") && !input.data?.location) {
    input.data = {...input.data, location:profileLocation};
  }
  if(entity.parent&&!referenceId(input.data?.location??previous?.data.location)&&!profileLocation) {
    const parent=referenceId(input.data?.[entity.parent]??previous?.data[entity.parent]);
    if(parent) {
      const linked=await recordById(db,parent);
      if(profile)await assertReferenceAccess(db,profile,linked);
      if(linked.location_id)input.data={...input.data,location:linked.location_id};
    }
  }
  if(entity.key==="job"&&!referenceId(input.data?.location??previous?.data.location)&&!profileLocation) {
    const ids=valueArray(input.data?.technicians??previous?.data.technicians);
    const links=await Promise.all(ids.map(id=>recordById(db,id)));
    for(const link of links)if(profile)await assertReferenceAccess(db,profile,link);
    const locations=[...new Set(links.filter(link=>link.kind==="technician"&&link.location_id).map(link=>link.location_id))];
    if(locations.length===1)input.data={...input.data,location:locations[0]};
  }
  const zone = await timezoneFor(db,entity,input,previous);
  const data = normalizeDraft(entity,input,zone,previous);
  if(entity.key==="customer"&&data.sms_consent===true&&previous?.data.sms_consent!==true) {
    if(!e164(stringValue(data.phone))) throw new AppError("Enter a valid mobile number before recording SMS permission.");
    data.sms_consent_source=profile?"operator":"local-fixture";
    data.sms_consent_subject="customer";
    data.sms_consent_recorded_by=profile?.id??"local-demo";
  }
  if(entity.key==="status_label") {
    if(!entityFor(stringValue(data.target)).states.includes(stringValue(data.stage)))
      throw new AppError("Enter a supported workflow status key.");
  }
  if(entity.key==="document_settings" && data.logo_url) {
    const url=URL.parse(stringValue(data.logo_url));
    if(url?.protocol!=="https:"||url.username||url.password) throw new AppError("Use a public HTTPS logo URL.");
  }
  if (entity.key === "coupon" && data.code) data.code = stringValue(data.code).trim().toUpperCase();
  const references = await referenceRecords(db,entity,data,profile);
  if (entity.key === "service") {
    data.required_steps_template = checklistTitles(stringValue(data.required_steps_template)).join("\n") || null;
  }
  if (entity.key==="job" || entity.key==="estimate") {
    const site=references.get(stringValue(data.site));
    const asset=references.get(stringValue(data.equipment));
    if (site && data.customer && site.customer_id!==data.customer) throw new AppError("Choose a site for this customer.");
    if (site && !data.customer) data.customer=site.customer_id;
    if (asset && (!site || asset.parent_id!==site.id)) throw new AppError("Choose equipment installed at the selected site.");
    if (site && (!previous || previous.data.site!==data.site) && site.data.address) data.address=site.data.address;
  }
  if (entity.key === "job") {
    const arrivalStart=Date.parse(stringValue(data.arrival_from));
    const arrivalEnd=Date.parse(stringValue(data.arrival_to));
    if ((Number.isFinite(arrivalStart) || Number.isFinite(arrivalEnd)) && !(arrivalEnd>arrivalStart)) {
      throw new AppError("Enter both arrival times in the correct order.");
    }
    if (status==="completed" && previous) {
      const unfinished=must(await db.from("app_records").select("id").eq("kind","job_task").eq("parent_id",previous.id)
        .eq("data->>required_step","true").not("status","in","(done,archived)").limit(1));
      if (unfinished?.length) throw new AppError("Complete the required job tasks before finishing.",409,"CHECKLIST");
    }
    const service = references.get(stringValue(data.service));
    const required = previous ? valueArray(previous.data.required_steps)
      : checklistTitles(stringValue(service?.data.required_steps_template));
    const current = valueArray(previous?.data.checked_steps);
    const checked = previous && draft.data?.checked_steps !== undefined
      ? checkedSteps(draft.data.checked_steps, required.length) : current;
    if (status === "completed" && checked.length < required.length) {
      throw new AppError("Complete every required service step before finishing this job.",409,"CHECKLIST");
    }
    data.required_steps = required;
    data.checked_steps = checked;
  }
  const previousRefIds = new Set(Object.values(previous?.data ?? {}).flatMap((value) =>
    typeof value === "string" ? [value] : valueArray(value)));
  for (const link of references.values()) {
    if (link.status === "archived" && !previousRefIds.has(link.id)) throw new AppError("A selected item is archived.");
  }

  const reserve = entity.reserve;
  const occurrence = reserve?.occurrence ? references.get(stringValue(data[reserve.occurrence])) : undefined;
  const parentId = entity.parent ? referenceId(data[entity.parent]) : null;
  const parent = parentId ? references.get(parentId) : undefined;
  const slots=entity.key==="job"?valueArray(data.technicians).map(id=>references.get(id)!):[];
  const slotLocations=[...new Set(slots.map(slot=>slot.location_id).filter(Boolean))];
  const location = occurrence?.location_id ?? referenceId(data.location) ?? parent?.location_id ??
    (profileLocation || (slotLocations.length===1?slotLocations[0]:null));
  const customer = referenceId(data.customer) ?? parent?.customer_id ?? (entity.key === "customer" ? null : previous?.customer_id ?? null);
  for(const reference of references.values()) {
    if(customer && reference.customer_id && reference.customer_id!==customer) {
      throw new AppError("Choose related records for the same customer.",409,"REFERENCE");
    }
  }
  if (profileLocation && location !== profileLocation && previous?.id !== profileLocation) {
    throw new AppError("Choose your assigned location.",403,"ACCESS");
  }
  if (location && entity.fields.some((field) => field.key === "location")) {
    data.location = location;
    if (zone === defaultZone && occurrence?.data.timezone) data.timezone = occurrence.data.timezone;
  }
  if(profile && isOperator(profile) && fieldTargets.some(kind=>kind===entity.key)) {
    const configs=must(await db.from("app_records").select("*").eq("kind","custom_field")
       .eq("status","active").eq("data->>target",entity.key).limit(150)) as AppRecord[];
    const active=customFields(configs,entity.key,location);
    if(active.length) data.custom_values=JSON.stringify(updateCustomValues(active,previous?.data.custom_values,draft.data?.custom_values,true));
  }
  if (customer && entity.fields.some((field) => field.key === "customer")) data.customer = customer;

  let assignee = referenceId(data.assignee);
  if(entity.key==="job"&&["scheduled","in_progress"].includes(status)) {
    if(!slots.length||slots.some(slot=>slot.status!=="active"||slot.location_id&&slot.location_id!==location))
      throw new AppError("Choose active capacity-tracked technician slots at this location.",409,"SCHEDULE");
    const accounts=[...new Set(slots.map(slot=>slot.assignee_id).filter((id):id is string=>!!id))];
    const slotsChanged=JSON.stringify(valueArray(previous?.data.technicians).sort())!==JSON.stringify(valueArray(data.technicians).sort());
    if(assignee&&!accounts.includes(assignee)&&(!slotsChanged||assignee!==previous?.assignee_id))
      throw new AppError("Choose an account linked to the selected technician slots.",409,"SCHEDULE");
    if(!assignee||!accounts.includes(assignee)) {
      if(accounts.length>1) throw new AppError("Choose the assigned account from the selected technician slots.",409,"SCHEDULE");
      assignee=accounts[0]??null;
    }
    data.assignee=assignee;
  }
  if (assignee) {
    const assigneeProfile = must(await db.from("app_profiles").select("id,role,active,location_id").eq("id",assignee).maybeSingle()) as Profile | null;
    if (!assigneeProfile?.active || assigneeProfile.role === "customer" ||
      (["job","technician"].includes(entity.key)&&assigneeProfile.role==="vendor")||
      (assigneeProfile.location_id && location && assigneeProfile.location_id !== location)) {
      throw new AppError("Select an active team member who can access this location.");
    }
  }

  if(entity.key==="estimate"&&status==="accepted"&&previous?.status!=="accepted"&&profile&&isOperator(profile)){
    data.office_accepted_by=profile.id;
    data.office_accepted_at=new Date().toISOString();
    data.office_accepted_version=(previous?.version??0)+1;
  }
  if (entity.key === "ticket" && status === "approved" && previous?.status !== "approved") {
    data.approved_at = new Date().toISOString();
    data.approved_by = profile?.name ?? "Operator";
    data.approved_amount_cents = numberValue(data.estimate);
  }
  if (entity.key === "ticket" && ["scheduled","in_progress","completed","closed"].includes(status) &&
    numberValue(data.estimate) > 0 && numberValue(data.approved_amount_cents) < numberValue(data.estimate)) {
    throw new AppError("Approve the estimate before scheduling or completing this work.",409,"APPROVAL");
  }
  if (previous?.status !== status && ["closed","completed","complete"].includes(status)) data.completed_at = new Date().toISOString();

  const start = occurrence?.starts_at ?? (stringValue(data.starts_at) || null);
  const end = occurrence?.ends_at ?? (stringValue(data.ends_at) || null);
  if (end) validScheduledTime(start,end);
  const reserves = !!reserve?.states.includes(status);
  const requestedResources = [
    ...selectedResources(data,reserve?.resources),
    ...selectedResources(data,reserve?.resource),
    ...selectedResources(occurrence?.data ?? {},reserve?.inheritResources),
    ...(occurrence ? [occurrence.id] : []),
  ];
  const resources = reserves ? [...new Set(requestedResources)] : [];
  const qty = reserve?.quantity ? numberValue(data[reserve.quantity]) : 1;
  if (reserves || ["departure","session"].includes(entity.key) && status === "open" ||
    entity.key === "ticket" && status === "scheduled") validScheduledTime(start,end);
  if (reserves && entity.key === "event" && !resources.length) {
    throw new AppError("Choose at least one venue space to hold this date.");
  }
  if (reserves && occurrence && occurrence.status !== "open" &&
    (!previous || previous.parent_id !== occurrence.id || closedStates.has(previous.status) || previous.status === "waitlisted")) {
    throw new AppError("This session or departure is closed to new bookings.");
  }
  if (reserves && occurrence && (!previous || previous.status === "waitlisted") && start && Date.parse(start) <= Date.now()) {
    throw new AppError("Choose a future time.");
  }
  if (entity.key === "event" && resources.length) {
    const guests = numberValue(data.guests);
    const roomLimit = resources.reduce((sum,id) => sum + numberValue(references.get(id)?.data.guest_capacity),0);
    if (roomLimit && guests > roomLimit) throw new AppError("The selected spaces do not fit this group.");
  }
  if (entity.key === "session" && data.room &&
    numberValue(references.get(stringValue(data.room))?.data.guest_capacity) < numberValue(data.capacity)) {
    throw new AppError("The session capacity exceeds the room limit.");
  }
  if (entity.key === "reservation" && status === "checked_in" && data.waiver_required && !data.waiver_signed) {
    throw new AppError("A signed waiver is required before check-in.",409,"WAIVER");
  }

  let amount = totalAmount(data);
  if (entity.key === "reservation" && occurrence && numberValue(data.amount) === 0) {
    const changedTerms = !previous || ["quantity","departure","tier","addons","coupon"].some((key) =>
      JSON.stringify(previous.data[key]) !== JSON.stringify(data[key]));
    amount = changedTerms ? await tourPrice(db,data,occurrence,references) : previous!.amount_cents;
  }
  if (entity.key === "enrollment" && occurrence && !data.pass && numberValue(data.amount) === 0) amount = occurrence.amount_cents;
  if (numberValue(data.deposit) > amount) throw new AppError("The deposit cannot exceed the total.");

  if (previous&&(previous.data.signed_name||previous.kind==="estimate"&&(previous.status==="accepted"||previous.data.accepted_terms_locked===true)) &&
    (draft.title!==previous.title || customer!==previous.customer_id || location!==previous.location_id ||
    ["amount","line_items","tax_percent","fees","discount","deposit","contract","notes","starts_at","ends_at","guests","spaces","menus","package",
      "customer","service","site","address","valid_until","document_terms","document_footer","document_sender"]
      .some((key) => JSON.stringify(data[key]??null) !== JSON.stringify(previous.data[key]??null)))) {
    throw new AppError("The terms of an accepted proposal are locked. Create a revised copy for new terms.",409,"SIGNATURE");
  }
  if (previous && amount !== previous.amount_cents) {
    const charge = must(await db.from("app_payments").select("id").eq("record_id",previous.id)
      .in("status",["open","paid","issue"]).limit(1)) as {id:string}[];
    if (charge.length) throw new AppError("Resolve the existing payment before changing this total.",409,"PAYMENT");
  }
  const holding = !!reserve?.holding?.includes(status);
  const holdUntil = holding ? (previous?.hold_until ?? new Date(Date.now() + (reserve?.minutes ?? 30) * 60000).toISOString()) : null;

  return {
    row: {
      id: previous?.id ?? draft.id ?? randomUUID(),kind:entity.key,title:draft.title,status,data,
      customer_id:customer,location_id:location,parent_id:parentId,assignee_id:assignee,
      starts_at:start,ends_at:end,hold_until:holdUntil,amount_cents:amount,version:draft.version ?? (previous?.version ?? 0),
    },
    resources,quantity:qty,credit:entity.key === "enrollment" && reserves && customer && data.pass
      ? referenceId(data.pass) : null,
  };
}

export async function writePrepared(db: AdminClient, prepared: Prepared, profile?: Profile, event: RecordData = {}) {
  return first(must(await db.rpc("app_save_record",{
    p_actor:profile?.id ?? null,p_row:prepared.row,p_resources:prepared.resources,
    p_quantity:prepared.quantity,p_credit:prepared.credit,p_event:event,
  })) as AppRecord | AppRecord[]);
}

function canonicalDraft(value:unknown):unknown {
  if(Array.isArray(value))return value.map(canonicalDraft);
  if(value&&typeof value==="object")return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b))
    .map(([key,entry])=>[key,canonicalDraft(entry)]));
  return value;
}

export async function readRecordAttempt(profile:Profile,requestId:string) {
  assertOperator(profile);
  const db=admin();
  const prior=must(await db.from("app_record_requests").select("record_id").eq("actor_id",profile.id).eq("request_id",requestId).maybeSingle());
  if(!prior)return {record:null};
  const row=await recordById(db,prior.record_id);
  assertReader(profile,row);
  return {record:visibleRecord(profile,row)};
}

export async function saveRecord(draft: RecordDraft, profile: Profile) {
  const db = admin();
  const event:RecordData={};
  if(draft.requestId) {
    if(draft.id)throw new AppError("Use a creation request only for a new record.");
    assertOperator(profile);
    const digest=createHash("sha256").update(JSON.stringify(canonicalDraft(draft))).digest("hex");
    const matches=must(await db.rpc("app_record_retry",{p_actor:profile.id,p_request:draft.requestId,p_digest:digest})) as AppRecord[];
    if(matches.length){assertReader(profile,matches[0]);return {row:matches[0],reused:true};}
    event.request_id=draft.requestId;event.request_digest=digest;
  }
  if(draft.occurrence) {
    if(draft.id||draft.kind!=="job"||draft.data?.plan!==draft.occurrence.plan)throw new AppError("Choose a service plan for this new visit.");
    assertOperator(profile);
    event.plan_id=draft.occurrence.plan;event.plan_due=draft.occurrence.due;event.plan_version=draft.occurrence.version;
  }
  const previous = draft.id ? await recordById(db,draft.id) : undefined;
  if(previous) assertReader(profile,previous);
  if (previous && previous.kind !== draft.kind) throw new AppError("This record type cannot change.");
  if(previous?.status==="archived" && recoverableConfiguration.has(previous.kind) && draft.status && draft.status!==previous.status) {
    throw new AppError("Use Restore configuration to restore this item.",403,"ACCESS");
  }
  if (previous && draft.version === undefined) throw new AppError("Refresh this record before changing it.",409,"STALE");
  const prepared = await prepareRecord(db,draft,previous,profile);
  const row=await writePrepared(db,prepared,profile,event);
  assertReader(profile,row);
  return {row,reused:!draft.id&&row.id!==prepared.row.id};
}

export async function listWorkspace(profile: Profile) {
  const db = admin();
  let query = db.from("app_records").select("*").order("created_at",{ascending:false}).limit(1000);
  if (profile.role === "technician") query = query.eq("assignee_id",profile.id).eq("kind","job");
  if (profile.role === "vendor") query = query.eq("assignee_id",profile.id);
  if (profile.role === "customer") {
    if (!profile.customer_id) return [];
    query = query.or("customer_id.eq." + profile.customer_id + ",id.eq." + profile.customer_id);
  }
  if (profile.role === "staff" && profile.location_id) {
    query = query.or("location_id.eq." + profile.location_id + ",id.eq." + profile.location_id);
  }
  const rows = must(await query) as AppRecord[];
  return rows.map((row) => visibleRecord(profile,row));
}

export function visibleRecord(profile: Profile,row:AppRecord):AppRecord {
  if (isOperator(profile)) return row;
  if (profile.role==="technician") {
    const keys=new Set(["address","starts_at","ends_at","arrival_from","arrival_to","service",
      "completion","notes","required_steps","checked_steps","timezone","document_number"]);
    return {...row,amount_cents:0,customer_id:null,data:Object.fromEntries(Object.entries(row.data).filter(([key])=>keys.has(key)))};
  }
  const fields = profile.role === "vendor" ? new Set([
    ...entityFor(row.kind).expose ?? [],"entry_notes","availability","resolution","timezone",
  ]) : new Set([...entityFor(row.kind).expose ?? [],"payment_status","paid_cents","timezone"]);
  if (row.kind === "customer") fields.add("email");
  return {...row, data:Object.fromEntries(Object.entries(row.data).filter(([key]) => fields.has(key)))};
}

export function draftFor(entity: Entity, kind: string, data: Record<string, FieldValue>, title: string): RecordDraft {
  return {kind,title,data:Object.fromEntries(
    entity.fields.filter((field) => data[field.key] !== undefined)
      .map((field) => [field.key,fieldToDraft(field,data[field.key])]),
  )};
}

export function copiedValue(target: Entity, destination: string, value: FieldValue): FieldValue | unknown {
  const field = target.fields.find((candidate) => candidate.key === destination);
  return field ? fieldToDraft(field,field.type === "references" && typeof value === "string" ? [value] : value) : value;
}
