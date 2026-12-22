import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { createClient } from "@supabase/supabase-js";
import { admin, first, integrationsMode, must, publicConfig } from "../lib/database";
import { definition } from "../lib/definition";
import type { AppRecord, Charge } from "../lib/model";

loadEnvFile(".env.local");
assert.equal(integrationsMode(),"demo","Tests require a loopback database with synthetic data.");
const fixture = JSON.parse(readFileSync("artifacts/demo.json","utf8")) as {
  ids:Record<string,string>;ownerEmail:string;guestEmail:string;scopedEmail:string;password:string;owner:string;staff:string;
  unusedAt:string;unusedEnd:string;
};
const db = admin();
const url = publicConfig();
const newClient = () => createClient(url.url,url.key,{auth:{persistSession:false,autoRefreshToken:false}});
const guest = newClient();
const staff = newClient();
const anon = newClient();
const auth = await guest.auth.signInWithPassword({email:fixture.guestEmail,password:fixture.password});
assert.equal(auth.error,null,"A synthetic customer can use Supabase Auth.");
assert.equal((await staff.auth.signInWithPassword({email:fixture.scopedEmail,password:fixture.password})).error,null);
assert.deepEqual(must(await guest.from("app_records").select("id")),[],"Customers use the filtered API, not raw sensitive records.");
assert.deepEqual(must(await staff.from("app_records").select("id").eq("id",fixture.ids.remote)),[]);
assert.ok((await anon.from("app_records").select("id")).error,"Anonymous callers cannot read application records.");
const unauthorized = await guest.rpc("app_save_record",{p_actor:null,p_row:{id:randomUUID(),kind:"job",title:"Guest write",status:"new"}});
assert.ok(unauthorized.error,"Authenticated customers cannot directly invoke privileged mutation.");
console.log("✓ Migrations, authentication, row access, and restricted RPCs");

{
  const id=randomUUID();
  const start="2020-04-02T16:00:00Z",end="2020-04-02T17:00:00Z";
  must(await db.from("app_job_time").insert({id,job_id:null,location_id:fixture.ids.remote,person_id:fixture.owner,started_at:start,ended_at:end,note:"Synthetic standalone hours"}));
  try {
    const result=await db.rpc("app_log_job_time",{p_job:fixture.ids.primary,p_actor:fixture.staff,p_action:"manual",p_request:id,
      p_person:fixture.owner,p_start:start,p_end:end,p_note:"Synthetic standalone hours"});
    assert.ok(result.error,"A request from another scope cannot resolve as a job time retry.");
  } finally {
    must(await db.from("app_job_time").delete().eq("id",id));
  }
}

{
  const phone = "+14155550116";
  const initialStop = "2026-11-27T10:00:00Z";
  const event = (active:boolean, occurredAt:string|null) => ({
    p_phone:phone, p_message_sid:"SM"+randomUUID().replaceAll("-",""), p_active:active, p_occurred_at:occurredAt,
  });
  const start = event(false,"2026-11-27T10:01:00Z");
  const olderStop = event(true,initialStop);
  const sameSecondStop = event(true,start.p_occurred_at);
  const sameSecondStart = event(false,start.p_occurred_at);
  const verifiedStart = event(false,"2026-11-27T10:02:00Z");
  const unverifiedStart = event(false,null);
  const unverifiedStop = event(true,null);
  const apply = async (value: ReturnType<typeof event>) => must(await db.rpc("app_apply_twilio_sms_consent",value));
  const active = async () => first(must(await db.from("app_sms_opt_out").select("active").eq("phone",phone).single())).active;
  try {
    must(await db.from("app_sms_opt_out").insert({phone,recorded_at:initialStop}));
    assert.equal(await active(),true,"Existing opt-outs are active.");
    assert.ok((await guest.rpc("app_apply_twilio_sms_consent",start)).error);
    assert.ok((await db.rpc("app_apply_twilio_sms_consent",unverifiedStart)).error);
    await apply(start);
    assert.equal(await active(),false,"A newer verified START lifts the Twilio block.");
    await apply(olderStop);
    assert.equal(await active(),false,"An older STOP cannot clear newer re-consent.");
    await Promise.all([apply(sameSecondStop),apply(sameSecondStart)]);
    assert.equal(await active(),true,"STOP wins a tie between events in the same second.");
    await apply(start);
    assert.equal(await active(),true,"Retrying the same START cannot undo a later STOP.");
    await apply(verifiedStart);
    await apply(sameSecondStop);
    assert.equal(await active(),false,"Retrying the same STOP preserves newer re-consent.");
    await apply(unverifiedStop);
    assert.equal(await active(),true,"STOP still blocks texts when Twilio message lookup is unavailable.");
  } finally {
    must(await db.from("app_sms_opt_out").delete().eq("phone",phone));
    must(await db.from("app_provider_events").delete().eq("provider","twilio_sms_consent")
      .in("id",[start,olderStop,sameSecondStop,sameSecondStart,verifiedStart,unverifiedStart,unverifiedStop].map(({p_message_sid}) => p_message_sid)));
  }
  console.log("✓ Twilio consent ordering, duplicate events, and access checks");
}

const resource = first(must(await db.from("app_records").insert({kind:"resource",title:"Synthetic race room",
  status:"active",data:{capacity:1}}).select("*").single()) as AppRecord|null);
const idA = randomUUID();
const idB = randomUUID();
const body = (id:string,title:string,hold?:string) => ({
  p_actor:null,p_row:{id,kind:"test_booking",title,status:"pending",version:0,starts_at:fixture.unusedAt,
    ends_at:fixture.unusedEnd,hold_until:hold ?? null,amount_cents:7500},p_resources:[resource.id],p_quantity:1,
});
const hold = new Date(Date.now()+1800000).toISOString();
const results = await Promise.all([
  db.rpc("app_save_record",body(idA,"Concurrent visitor A",hold)),
  db.rpc("app_save_record",body(idB,"Concurrent visitor B",hold)),
]);
try {
  assert.equal(results.filter(({error})=>error===null).length,1);
  assert.match(results.find(({error})=>error)?.error?.message ?? "",/CAPACITY:/);
  const winner = first(results.find(({error})=>!error)!.data as AppRecord|AppRecord[]);
  const charge = first(must(await db.rpc("app_begin_payment",{p_record:winner.id,p_version:winner.version,
    p_purpose:"booking",p_amount:7500,p_period:null,p_target:"confirmed"})) as Charge|Charge[]);
  const past = new Date(Date.now()-60000).toISOString();
  must(await db.from("app_records").update({hold_until:past}).eq("id",winner.id));
  must(await db.from("app_allocations").update({expires_at:past}).eq("record_id",winner.id));
  const nextId = winner.id===idA ? idB:idA;
  const next = first(must(await db.rpc("app_save_record",body(nextId,"New visitor",hold))) as AppRecord|AppRecord[]);
  const event = {p_event_id:"evt_database_"+charge.id,p_payment:charge.id,p_category:"paid",
    p_amount:7500,p_currency:"usd",p_checkout:"checkout_fixture",p_intent:"intent_fixture",p_subscription:null};
  assert.equal(must(await db.rpc("app_apply_payment",event)),"needs_review");
  assert.equal(must(await db.rpc("app_apply_payment",event)),"duplicate");
  const confirmed = first(must(await db.from("app_records").select("*").eq("id",winner.id).single()) as AppRecord|null);
  assert.equal(confirmed.status,"pending");
  assert.equal(confirmed.data.payment_status,"needs_review");
  assert.equal(next.status,"pending");
  must(await db.from("app_provider_events").delete().eq("id",event.p_event_id));
  must(await db.from("app_payments").delete().eq("id",charge.id));
} finally {
  must(await db.from("app_records").delete().in("id",[idA,idB]));
  must(await db.from("app_records").delete().eq("id",resource.id));
}
console.log("✓ Concurrent capacity, expired-hold reconciliation, and idempotent payment events");


if (definition.slug === "studio-booking") {
  const passId = randomUUID();
  const bookingId = randomUUID();
  const renewalId = "evt_renewal_" + passId;
  const failedId = "evt_failed_" + passId;
  must(await db.from("app_records").insert([{id:passId,kind:"pass",title:"Synthetic membership cycle",status:"active",
    customer_id:fixture.ids.member,data:{credits:5}},
    {id:bookingId,kind:"enrollment",title:"Synthetic previous-cycle visit",status:"checked_in",customer_id:fixture.ids.member,data:{}}]));
  const charge = first(must(await db.from("app_payments").insert({record_id:passId,purpose:"membership",amount:5000,
    currency:"usd",status:"paid",period:"month",provider_subscription:"sub_cycle_fixture"}).select("*").single()) as Charge|null);
  try {
    must(await db.from("app_credit_uses").insert({pass_id:passId,enrollment_id:bookingId,cycle:0}));
    const next = {p_event_id:renewalId,p_payment:charge.id,p_category:"renewal",p_amount:5000,p_currency:"usd",
      p_checkout:null,p_intent:null,p_subscription:"sub_cycle_fixture",p_occurred_at:10};
    assert.equal(must(await db.rpc("app_apply_payment",next)),"active");
    assert.equal(must(await db.rpc("app_apply_payment",next)),"duplicate");
    const renewed = first(must(await db.from("app_records").select("*").eq("id",passId).single()) as AppRecord|null);
    assert.equal(renewed.data.credit_cycle,1);
    assert.deepEqual(must(await db.from("app_credit_uses").select("enrollment_id").eq("pass_id",passId).eq("cycle",1)),[]);
    assert.equal(must(await db.rpc("app_apply_payment",{...next,p_event_id:failedId,p_category:"renewal_failed",p_occurred_at:20})),"overdue");
    const failed = first(must(await db.from("app_records").select("*").eq("id",passId).single()) as AppRecord|null);
    assert.equal(failed.status,"overdue");
  } finally {
    must(await db.from("app_provider_events").delete().in("id",[renewalId,failedId]));
    must(await db.from("app_credit_uses").delete().eq("pass_id",passId));
    must(await db.from("app_payments").delete().eq("record_id",passId));
    must(await db.from("app_records").delete().in("id",[bookingId,passId]));
  }
  console.log("✓ Recurring membership renewal resets credits and failed billing marks the pass overdue");
}

const ownerId = (JSON.parse(readFileSync("artifacts/demo.json","utf8")) as {owner:string}).owner;
const offlineId = randomUUID();
const invoice = first(must(await db.from("app_records").insert({kind:"invoice",title:"Synthetic offline payment test",
  status:"open",amount_cents:5000}).select("*").single()) as AppRecord|null);
const recordReceipt = (request:string,cents:number) => db.rpc("app_record_offline_payment",{
  p_actor:ownerId,p_record:invoice.id,p_key:request,p_amount:cents,p_tender:"check",p_note:"Synthetic check",
  p_received:"2026-11-27T20:00:00.000Z",p_purpose:"invoice",p_target:"paid",
});
try {
  const [one,two] = await Promise.all([recordReceipt(offlineId,1500),recordReceipt(offlineId,1500)]);
  assert.equal(one.error,null,one.error?.message);
  assert.equal(two.error,null,two.error?.message);
  const receipts = must(await db.from("app_payments").select("*").eq("record_id",invoice.id)) as Charge[];
  assert.equal(receipts.length,1,"A duplicate receipt key posts the same payment once.");
  assert.equal(receipts[0].tender,"check");
  const tooMuch = await recordReceipt(randomUUID(),3501);
  assert.match(tooMuch.error?.message ?? "",/remaining balance/);
  const changed = await db.rpc("app_reverse_offline_payment",{
    p_actor:ownerId,p_record:invoice.id,p_payment:offlineId,p_reason:"Duplicate check entry",
  });
  assert.equal(changed.error,null,changed.error?.message);
  const updated = first(must(await db.from("app_records").select("*").eq("id",invoice.id).single()) as AppRecord|null);
  assert.equal(updated.data.paid_cents,0);
  assert.equal(updated.status,"open");
  console.log("✓ Offline receipt retries, balance and reversal");
} finally {
  must(await db.from("app_payments").delete().eq("record_id",invoice.id));
  must(await db.from("app_records").delete().eq("id",invoice.id));
}

{
  const customer=first(must(await db.from("app_records").insert({kind:"customer",title:"Synthetic link recipient",status:"active",
    data:{email:"original@example.test"}}).select("*").single())) as AppRecord;
  const record=first(must(await db.from("app_records").insert({kind:"request",title:"Synthetic shared request",status:"new",customer_id:customer.id})
    .select("*").single())) as AppRecord;
  const key=randomUUID();
  try {
    must(await db.from("app_portal_links").insert({token_hash:key,record_id:record.id,expires_at:new Date(Date.now()+60000).toISOString()}));
    const lookup=()=>db.rpc("app_portal_record",{p_hash:key});
    assert.equal(must(await lookup()).length,1);
    assert.ok((await anon.rpc("app_portal_record",{p_hash:key})).error);
    must(await db.from("app_records").update({title:"Updated request"}).eq("id",record.id));
    assert.equal(must(await lookup()).length,1);
    must(await db.from("app_records").update({data:{email:"replacement@example.test"}}).eq("id",customer.id));
    assert.equal(must(await lookup()).length,0);
    assert.match((await db.rpc("app_guest_message",{p_hash:key,p_record:record.id,p_text:"Synthetic reply"})).error?.message??"",/NOT_FOUND/);
  } finally {
    must(await db.from("app_records").delete().eq("id",record.id));
    must(await db.from("app_records").delete().eq("id",customer.id));
  }
}

{
  const id=randomUUID();
  const invoiceRow={id,kind:"invoice",title:"Synthetic settlement guard",status:"paid",amount_cents:1000,version:0};
  assert.match((await db.rpc("app_save_record",{p_actor:ownerId,p_row:invoiceRow})).error?.message??"",/PAYMENT:/);
  const opened=first(must(await db.rpc("app_save_record",{p_actor:ownerId,p_row:{...invoiceRow,status:"open"}}))) as AppRecord;
  const start=await db.rpc("app_begin_payment",{p_record:id,p_version:opened.version,p_purpose:"invoice",p_amount:1000,p_period:null,p_target:"paid"});
  assert.equal(start.error,null);
  const payment=first(start.data) as Charge;
  try {
    const change=await db.rpc("app_save_record",{p_actor:ownerId,p_row:{...opened,customer_id:fixture.ids.member,amount_cents:1500}});
    assert.match(change.error?.message??"",/PAYMENT:/);
    const settled=await db.rpc("app_apply_payment",{p_event_id:"evt_settle_"+payment.id,p_payment:payment.id,p_category:"paid",
      p_amount:1000,p_currency:"usd",p_checkout:"cs_fixture_"+payment.id,p_intent:"pi_fixture_"+payment.id,p_subscription:null});
    assert.equal(must(settled),"paid");
    const posted=first(must(await db.from("app_records").select("*").eq("id",id).single())) as AppRecord;
    assert.equal(posted.status,"paid");
    assert.equal(posted.data.paid_cents,1000);
    must(await db.from("app_provider_events").delete().eq("id","evt_settle_"+payment.id));
  } finally {
    must(await db.from("app_payments").delete().eq("id",payment.id));
    must(await db.from("app_records").delete().eq("id",id));
  }
}

{
  const id=randomUUID();
  const invoice=first(must(await db.from("app_records").insert({id,kind:"invoice",title:"Synthetic refund retry",
    status:"open",amount_cents:2000}).select("*").single())) as AppRecord;
  const begin={p_record:id,p_version:invoice.version,p_purpose:"invoice",p_amount:2000,p_period:null,p_target:"paid"};
  const charge=first(must(await db.rpc("app_begin_payment",begin))) as Charge;
  const intent="pi_order_"+charge.id;
  const paymentEvent={p_event_id:"evt_paid_"+charge.id,p_payment:charge.id,p_category:"paid",p_amount:2000,
    p_currency:"usd",p_checkout:"cs_order_"+charge.id,p_intent:intent,p_subscription:null};
  const refundEvent={p_event_id:"evt_early_"+charge.id,p_intent:intent,p_amount:500,p_currency:"usd"};
  try {
    assert.equal(must(await db.rpc("app_observe_stripe_refund",refundEvent)),"pending");
    assert.equal(must(await db.rpc("app_apply_payment",paymentEvent)),"paid");
    const read=async()=>first(must(await db.from("app_records").select("*").eq("id",id).single())) as AppRecord;
    assert.equal((await read()).data.paid_cents,1500);
    assert.equal((await read()).status,"open");
    const operation={p_actor:ownerId,p_record:id,p_payment:charge.id,p_request:randomUUID(),p_requested:250};
    const firstAttempt=first(must(await db.rpc("app_begin_refund",operation)));
    assert.equal(firstAttempt.amount,250);
    assert.equal(first(must(await db.rpc("app_begin_refund",operation))).id,firstAttempt.id);
    assert.match((await db.rpc("app_begin_refund",{...operation,p_request:randomUUID()})).error?.message??"",/PAYMENT:/);
    const observed={...refundEvent,p_event_id:"evt_next_"+charge.id,p_amount:750};
    assert.equal(must(await db.rpc("app_observe_stripe_refund",observed)),"refunded");
    assert.equal(must(await db.rpc("app_observe_stripe_refund",observed)),"duplicate");
    assert.equal(first(must(await db.rpc("app_begin_refund",operation))).status,"pending");
    assert.equal(must(await db.rpc("app_confirm_refund",{p_request:operation.p_request,p_refund:"re_fixture_"+operation.p_request,
      p_intent:intent,p_amount:250,p_observed:750})),"refunded");
    assert.equal(first(must(await db.rpc("app_begin_refund",operation))).status,"settled");
    assert.equal((await read()).data.paid_cents,1250);
    const next=first(must(await db.rpc("app_begin_payment",{...begin,p_version:(await read()).version,p_amount:750}))) as Charge;
    assert.equal(must(await db.rpc("app_close_unsubmitted_checkout",{p_actor:ownerId,p_record:id,p_payment:next.id,p_demo:true})),"void");
    assert.equal(must(await db.rpc("app_apply_payment",{...paymentEvent,p_event_id:"evt_late_"+next.id,p_payment:next.id,p_amount:750,
      p_intent:"pi_late_"+next.id,p_checkout:"cs_late_"+next.id})),"needs_review");
    assert.equal((await read()).data.payment_status,"needs_review");
  } finally {
    must(await db.from("app_payments").delete().eq("record_id",id));
    must(await db.from("app_records").delete().eq("id",id));
  }
}

{
  const prefix="rate-fixture:"+randomUUID();
  const attempt=(bucket:string)=>db.rpc("app_create_intake",{p_key:randomUUID(),p_bucket:bucket,
    p_contact:{name:"Synthetic budget",email:"budget@example.test",request_digest:"synthetic"},
    p_row:{id:randomUUID(),kind:"request",title:"Synthetic budget",status:"new"},p_resources:[],p_quantity:1,p_credit:null,
    p_token_hash:randomUUID(),p_token_expires:new Date(Date.now()+86400000).toISOString()});
  const fixtureRows=(count:number,oneBucket:boolean)=>Array.from({length:count},(_,index)=>({id:randomUUID(),
    bucket:oneBucket?prefix:prefix+":"+index,record_id:fixture.ids.request,request_digest:"synthetic"}));
  const limited=fixtureRows(12,true);
  try {
    must(await db.from("app_intake").insert(limited));
    assert.match((await attempt(prefix)).error?.message??"",/RATE_LIMIT:/);
  } finally {must(await db.from("app_intake").delete().in("id",limited.map(row=>row.id)));}
  const global=fixtureRows(120,false);
  try {
    must(await db.from("app_intake").insert(global));
    assert.match((await attempt(prefix+":new")).error?.message??"",/RATE_LIMIT:/);
  } finally {must(await db.from("app_intake").delete().in("id",global.map(row=>row.id)));}
  console.log("✓ Per-contact and installation-wide intake budgets");
}

{
  const slot=first(must(await db.from("app_records").insert({kind:"technician",title:"Synthetic linked slot",status:"active",
    location_id:fixture.ids.site,assignee_id:ownerId,data:{capacity:1}}).select("*").single())) as AppRecord;
  const free=first(must(await db.from("app_records").insert({kind:"technician",title:"Synthetic unlinked slot",status:"active",
    location_id:fixture.ids.site,data:{capacity:1}}).select("*").single())) as AppRecord;
  const id=randomUUID(),clock=randomUUID();
  const draft={id,kind:"job",title:"Synthetic dispatch",status:"scheduled",version:0,location_id:fixture.ids.site,
    assignee_id:ownerId,starts_at:fixture.unusedAt,ends_at:fixture.unusedEnd,data:{technicians:[slot.id]}};
  try {
    assert.match((await db.rpc("app_save_record",{p_actor:ownerId,p_row:{...draft,data:{}}})).error?.message??"",/SCHEDULE:/);
    const job=first(must(await db.rpc("app_save_record",{p_actor:ownerId,p_row:draft,p_resources:[slot.id]}))) as AppRecord;
    assert.match((await db.rpc("app_save_record",{p_actor:ownerId,p_row:{...slot,status:"inactive"}})).error?.message??"",/SCHEDULE:/);
    const clockBody={p_job:id,p_actor:ownerId,p_request:clock,p_person:ownerId,p_start:null,p_end:null,p_note:null};
    must(await db.rpc("app_log_job_time",{...clockBody,p_action:"start"}));
    const move={...job,assignee_id:null,data:{...job.data,technicians:[free.id],assignee:null}};
    assert.match((await db.rpc("app_save_record",{p_actor:ownerId,p_row:move,p_resources:[free.id]})).error?.message??"",/SCHEDULE:/);
    must(await db.rpc("app_log_job_time",{...clockBody,p_action:"stop"}));
    const reassigned=first(must(await db.rpc("app_save_record",{p_actor:ownerId,p_row:move,p_resources:[free.id]}))) as AppRecord;
    assert.equal(reassigned.assignee_id,null);
    assert.deepEqual(must(await db.from("app_allocations").select("resource_id").eq("record_id",id)),[{resource_id:free.id}]);
  } finally {
    must(await db.from("app_job_time").delete().eq("job_id",id));
    must(await db.from("app_records").delete().eq("id",id));
    must(await db.from("app_records").delete().in("id",[slot.id,free.id]));
  }
}

{
  const plan=first(must(await db.from("app_records").insert({kind:"plan",title:"Synthetic recurrence",status:"active",
    customer_id:fixture.ids.member,location_id:fixture.ids.site,data:{next_due:"2099-01-01",interval_days:30,timezone:"UTC"}})
    .select("*").single())) as AppRecord;
  const occurrence=(id:string)=>({p_actor:ownerId,p_row:{id,kind:"job",title:"Synthetic next visit",status:"new",
    customer_id:plan.customer_id,location_id:plan.location_id,data:{plan:plan.id}},p_event:{plan_id:plan.id,plan_due:"2099-01-01",plan_version:plan.version}});
  let job:AppRecord|undefined;
  try {
    const pair=await Promise.all([db.rpc("app_save_record",occurrence(randomUUID())),db.rpc("app_save_record",occurrence(randomUUID()))]);
    job=first(must(pair[0])) as AppRecord;
    assert.equal(first(must(pair[1])).id,job.id);
    const advanced=first(must(await db.from("app_records").select("*").eq("id",plan.id).single())) as AppRecord;
    assert.equal(advanced.data.next_due,"2099-01-31");
    assert.equal(advanced.version,plan.version+1);
    const key=randomUUID();
    const make=()=>db.rpc("app_save_record",{p_actor:ownerId,p_row:{id:randomUUID(),kind:"request",title:"Synthetic creation",status:"new"},
      p_event:{request_id:key,request_digest:"synthetic"}});
    const firstRecord=first(must(await make()));
    assert.equal(first(must(await make())).id,firstRecord.id);
    must(await db.from("app_records").delete().eq("id",firstRecord.id));
  } finally {
    if(job)must(await db.from("app_records").delete().eq("id",job.id));
    must(await db.from("app_records").delete().eq("id",plan.id));
  }
}

{
  const today=new Date().toISOString().slice(0,10);
  const oldDue=new Date(Date.now()-14*86400000).toISOString().slice(0,10);
  const milestone=new Date(Date.now()-7*86400000).toISOString().slice(0,10);
  const invoices=Array.from({length:31},()=>({id:randomUUID(),kind:"invoice",title:"Synthetic old due",status:"open",
    customer_id:fixture.ids.member,amount_cents:1000,data:{due_on:oldDue,timezone:"UTC"}}));
  const current={id:randomUUID(),kind:"invoice",title:"Synthetic current due",status:"open",customer_id:fixture.ids.member,
    amount_cents:1000,data:{due_on:today,timezone:"UTC"}};
  const abandoned=randomUUID();
  try {
    must(await db.from("app_records").insert([...invoices,current]));
    must(await db.from("app_messages").insert(invoices.map(row=>({record_id:row.id,recipient:"synthetic@example.test",channel:"email",
      subject:"Synthetic reminder",body:"Synthetic reminder",status:"simulated",dedup_key:"invoice:"+row.id+":"+milestone}))));
    must(await db.from("app_messages").insert({id:abandoned,record_id:current.id,recipient:"synthetic@example.test",channel:"email",
      subject:"Synthetic lease",body:"Synthetic lease",status:"sending",attempts:5,leased_at:"2000-01-01T00:00:00Z"}));
    must(await db.rpc("app_age_home_invoices",{p_limit:200}));
    assert.equal(first(must(await db.from("app_records").select("status").eq("id",invoices[0].id).single())).status,"overdue");
    const reminders=must(await db.rpc("app_due_invoice_reminders",{p_limit:30})) as {record_id:string}[];
    assert.ok(reminders.some(row=>row.record_id===current.id));
    must(await db.rpc("app_claim_messages",{p_limit:1}));
    assert.equal(first(must(await db.from("app_messages").select("status").eq("id",abandoned).single())).status,"unconfirmed");
  } finally {
    const ids=[...invoices.map(row=>row.id),current.id];
    must(await db.from("app_messages").delete().in("record_id",ids));
    must(await db.from("app_records").delete().in("id",ids));
  }
  console.log("✓ Due reminders, overdue classification, and abandoned final lease");
}

{
  const record=first(must(await db.from("app_records").insert({kind:"invoice",title:"Synthetic archived settlement",status:"open",
    amount_cents:1500,customer_id:fixture.ids.member}).select("*").single())) as AppRecord;
  const payment=first(must(await db.rpc("app_begin_payment",{p_record:record.id,p_version:record.version,p_purpose:"invoice",p_amount:1500,
    p_period:null,p_target:"paid"}))) as Charge;
  const intent="pi_archive_"+payment.id;
  const read=async()=>first(must(await db.from("app_records").select("*").eq("id",record.id).single())) as AppRecord;
  try {
    assert.equal(must(await db.rpc("app_apply_payment",{p_event_id:"evt_archive_"+payment.id,p_payment:payment.id,p_category:"paid",
      p_amount:1500,p_currency:"usd",p_checkout:"cs_archive_"+payment.id,p_intent:intent,p_subscription:null})),"paid");
    const paid=await read();
    const archived=first(must(await db.rpc("app_save_record",{p_actor:ownerId,p_row:{...paid,status:"archived"}}))) as AppRecord;
    assert.equal(archived.status,"archived");
    assert.equal(must(await db.rpc("app_observe_stripe_refund",{p_event_id:"evt_archive_refund_"+payment.id,p_intent:intent,p_amount:500,p_currency:"usd"})),"refunded");
    const reopened=await read();
    assert.equal(reopened.status,"open");
    assert.equal(reopened.data.paid_cents,1000);
  } finally {
    must(await db.from("app_payments").delete().eq("id",payment.id));
    must(await db.from("app_records").delete().eq("id",record.id));
  }
}
{
  const settings=first(must(await db.from("app_records").insert({kind:"document_settings",title:"Synthetic default",status:"active",
    data:{payment_terms:"First terms"}}).select("*").single())) as AppRecord;
  const estimate=first(must(await db.from("app_records").insert({kind:"estimate",title:"Synthetic estimate terms",status:"sent",
    customer_id:fixture.ids.member,amount_cents:1000}).select("*").single())) as AppRecord;
  try {
    assert.equal(estimate.data.document_terms,"First terms");
    must(await db.from("app_records").update({data:{payment_terms:"Different terms"}}).eq("id",settings.id));
    const accepted=first(must(await db.rpc("app_save_record",{p_actor:ownerId,p_row:{...estimate,status:"accepted"}}))) as AppRecord;
    assert.equal(accepted.data.document_terms,"First terms");
    assert.match((await db.rpc("app_save_record",{p_actor:ownerId,p_row:{...accepted,title:"Changed accepted terms"}})).error?.message??"",/SIGNATURE:/);
  } finally {
    must(await db.from("app_records").delete().in("id",[estimate.id,settings.id]));
  }
}

{
  const owner=fixture.owner;
  const contact=first(must(await db.from("app_records").insert({kind:"customer",title:"Synthetic delivery contact",
    status:"active",data:{email:"original-review@example.test"}}).select("*").single())) as AppRecord;
  const record=first(must(await db.from("app_records").insert({kind:"request",title:"Synthetic delivery boundary",status:"new",
    customer_id:contact.id}).select("*").single())) as AppRecord;
  const hash=randomUUID(),dedup="synthetic-review-"+randomUUID();
  try {
    const fields={record_id:record.id,recipient_customer_id:contact.id,record_generation:record.access_generation,
      contact_generation:contact.access_generation,recipient:"original-review@example.test",channel:"email",subject:"Synthetic",
      body:"Synthetic test",due_at:new Date().toISOString(),dedup_key:dedup,portal_expires_at:"2099-01-01T00:00:00Z"};
    assert.equal(must(await db.rpc("app_enqueue_customer_message",{p_message:fields,p_portal_hash:hash})),true);
    const queued=first(must(await db.from("app_messages").select("*").eq("dedup_key",dedup).single()));
    must(await db.from("app_messages").update({status:"sending",attempts:1,leased_at:new Date().toISOString()}).eq("id",queued.id));
    must(await db.from("app_records").update({data:{email:"changed-review@example.test"}}).eq("id",contact.id));
    assert.equal(must(await db.rpc("app_reserve_message",{p_id:queued.id,p_attempt:1,p_mode:"demo"})),"suppressed");
    must(await db.rpc("app_revoke_message_links",{p_actor:owner,p_record:record.id,p_message:queued.id}));
    assert.deepEqual(must(await db.rpc("app_portal_record",{p_hash:hash})),[]);
  } finally {
    must(await db.from("app_messages").delete().eq("record_id",record.id));
    must(await db.from("app_records").delete().eq("id",record.id));
    must(await db.from("app_records").delete().eq("id",contact.id));
  }
}

{
  const invoice=first(must(await db.from("app_records").insert({kind:"invoice",title:"Synthetic legacy provider issue",status:"open",
    amount_cents:1000}).select("*").single())) as AppRecord;
  const issue=first(must(await db.from("app_payments").insert({record_id:invoice.id,purpose:"invoice",amount:1000,currency:"usd",
    status:"issue",provider_intent:"pi_unknown_"+invoice.id,paid_at:new Date().toISOString()}).select("*").single())) as Charge;
  try {
    assert.match((await db.rpc("app_begin_refund",{p_actor:ownerId,p_record:invoice.id,p_payment:issue.id,
      p_request:randomUUID(),p_requested:1000})).error?.message??"",/PAYMENT:/);
    assert.equal(must(await db.rpc("app_observe_stripe_refund",{p_event_id:"evt_unknown_"+invoice.id,p_intent:issue.provider_intent,
      p_amount:1000,p_currency:"usd"})),"needs_review");
    assert.equal(first(must(await db.from("app_payments").select("status").eq("id",issue.id).single())).status,"issue");
  } finally {
    must(await db.from("app_payments").delete().eq("id",issue.id));
    must(await db.from("app_records").delete().eq("id",invoice.id));
  }
}
