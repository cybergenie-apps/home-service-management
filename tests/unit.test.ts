import { prepareTwilioSms, submitTwilioSms, twilioInboundMessageTime } from "../lib/twilio";
import { checkedSteps, checklistTitles } from "../lib/service-checklist";
import assert from "node:assert/strict";
import test from "node:test";
import { definition } from "../lib/definition";
import type { AppDefinition, Entity } from "../lib/model";
import { allowedPayments } from "../lib/payment-rules";
import { csvCell, readCsv } from "../lib/csv";
import { e164, localInput, moneyCents, normalizeDraft, toInstant, totalAmount } from "../lib/validation";
import { createPortalLink, submitIntake } from "../lib/intake";
import { randomUUID } from "node:crypto";
import type { AppRecord, Profile } from "../lib/model";
import { visibleDocumentSnapshot } from "../lib/document-snapshot";

const app:AppDefinition = definition;
function sampleRecord(input:Partial<AppRecord>={}):AppRecord {
  return {id:randomUUID(),kind:"customer",title:"Sample",status:"active",data:{},customer_id:null,location_id:null,
    parent_id:null,assignee_id:null,starts_at:null,ends_at:null,hold_until:null,amount_cents:0,version:1,
    created_at:"2026-11-30T00:00:00Z",updated_at:"2026-11-30T00:00:00Z",...input};
}
test("customer link issuance and quote inputs enforce their documented boundaries", async () => {
  const technician:Profile={id:randomUUID(),name:"Test technician",role:"technician",active:true,location_id:null,customer_id:null};
  await assert.rejects(createPortalLink(technician,randomUUID()),{status:403});
  await assert.rejects(submitIntake({requestId:randomUUID(),mode:"request",offer:randomUUID(),
    data:{address:"Test address",notes:"Test request"},name:"Test customer",email:"example@example.test",phone:"",smsConsent:false,waitlist:false}),{status:400});
});

test("issued office documents retain only authorized and typed related labels",()=>{
  const location=randomUUID();
  const profile:Profile={id:randomUUID(),name:"Test staff",role:"staff",active:true,location_id:location,customer_id:null};
  const customer=sampleRecord({title:"Sample customer",data:{company:"Sample company",email:"customer@example.test"}});
  const unrelated=sampleRecord({kind:"job",location_id:randomUUID(),amount_cents:10000});
  const invoice=sampleRecord({kind:"invoice",location_id:location,customer_id:customer.id,data:{notes:unrelated.id,customer:customer.id}});
  const rows=visibleDocumentSnapshot(invoice.id,[invoice,customer,unrelated],profile);
  assert.deepEqual(rows?.map(row=>row.id),[invoice.id,customer.id]);
  assert.deepEqual(rows?.[1].data,{company:"Sample company"});
  assert.equal(rows?.[1].amount_cents,0);
  assert.equal(visibleDocumentSnapshot(invoice.id,[invoice,customer],{...profile,location_id:randomUUID()}),null);
});
test("vertical forms and transitions only reference supported business records", () => {
  const kinds = new Set(app.entities.map(({key})=>key));
  assert.equal(kinds.size,app.entities.length);
  for (const entity of app.entities) {
    for (const field of entity.fields) if(field.target) assert.ok(kinds.has(field.target),entity.key+"."+field.key);
    for (const next of Object.values(entity.flow ?? {})) {
      assert.ok(next.every((state)=>entity.states.includes(state)),entity.key);
    }
    if(entity.reserve?.occurrence) assert.ok(entity.fields.some(({key})=>key===entity.reserve?.occurrence),entity.key);
    for(const link of entity.conversion ?? []) assert.ok(kinds.has(link.target),entity.key);
  }
  for (const mode of app.intake) {
    const entity = app.entities.find(({key})=>key===mode.kind)!;
    assert.ok(entity?.states.includes(mode.status),mode.key);
    assert.ok(mode.fields.every((key)=>entity.fields.some((field)=>field.key===key)),mode.key);
    if (mode.catalog) assert.ok(kinds.has(mode.catalog));
  }
});
test("locations normalize daylight-saving gaps and overlaps", () => {
  assert.equal(toInstant("2026-03-08T01:30","America/Los_Angeles"),"2026-03-08T09:30:00.000Z");
  assert.throws(()=>toInstant("2026-03-08T02:30","America/Los_Angeles"),/does not occur/);
  assert.throws(()=>toInstant("2026-02-31T12:00","America/Los_Angeles"),/calendar date/);
  assert.equal(toInstant("2026-11-01T01:30","America/Los_Angeles"),"2026-11-01T08:30:00.000Z");
  assert.equal(localInput("2026-11-01T09:30:00Z","America/Los_Angeles"),"2026-11-01T01:30");
});
test("totals use integer cents and enforce bounds", () => {
  assert.equal(moneyCents("10.03"),1003);
  assert.throws(()=>moneyCents("1.001"),/two decimals/);
  assert.equal(totalAmount({discount:500,tax_percent:10,fees:250,line_items:[
    {description:"Work",quantity:3,unit_cents:2050},
  ]}),6465);
});
test("form normalization rejects empty required fields and preserves server-derived fields", () => {
  const entity:Entity = {key:"sample",label:"Sample",plural:"Samples",description:"Demo",icon:"inbox",section:"operations",
    fields:[{key:"guest",label:"Guest",type:"text",required:true}],states:["new"]};
  assert.throws(()=>normalizeDraft(entity,{title:"Sample",kind:"sample",data:{guest:""}},"UTC"),/required/);
  const previous = {data:{guest:"Avery",paid_cents:340}};
  assert.deepEqual(normalizeDraft(entity,{title:"Sample",kind:"sample",data:{paid_cents:0}},"UTC",previous),
    {guest:"Avery",paid_cents:340,timezone:"UTC"});
});
test("CSV round trips quoted values safely and blocks spreadsheet formula execution", () => {
  assert.deepEqual(readCsv('title,note\r\n"Avery, Casey","Line 1\nLine ""2"""'),[{title:"Avery, Casey",note:'Line 1\nLine "2"'}]);
  assert.throws(()=>readCsv("title,title\nA,B"),/unique/);
  assert.equal(csvCell("=SUM(A1:A2)"),'"\'=SUM(A1:A2)"');
});
test("deposit and balance rules use posted payments and exclude expired holds", () => {
  const entity:Pick<Entity,"payments"> = {payments:[{purpose:"deposit",label:"Deposit",states:["accepted"],amount:"deposit"},
    {purpose:"balance",label:"Balance",states:["accepted"],amount:"balance"}]};
  const row = {status:"accepted",amount_cents:1500,hold_until:null,data:{deposit:300,paid_cents:300}};
  assert.deepEqual(allowedPayments(entity,row).map(({amount})=>amount),[1200]);
  assert.equal(allowedPayments(entity,{...row,hold_until:"2000-01-01T00:00:00Z"}).length,0);
});
test("phone numbers normalize country codes for transactional consent", () => {
  assert.equal(e164("(415) 555-0101"),"+14155550101");
  assert.equal(e164("+44 20 7946 0018"),"+442079460018");
  assert.equal(e164("not a phone"),"");
});

test("required checklist steps remain distinct and only accept saved indexes", () => {
  assert.deepEqual(checklistTitles(" Filter \r\n\r\n Test system "),["Filter","Test system"]);
  assert.throws(() => checklistTitles("Filter\nfilter"),/different title/);
  assert.deepEqual(checkedSteps(["1","0","1"],2),["1","0"]);
  assert.throws(() => checkedSteps(["2"],2),/steps saved on this job/);
});

test("dispatch groups jobs by technician", async () => {
  const {dispatchJobs,byTechnician} = await import("../lib/dispatch");
  const examples:Partial<import("../lib/model").AppRecord>[] = [
    {id:"new",kind:"job",status:"scheduled",customer_id:"c",starts_at:"2026-12-02T01:00:00Z",data:{technicians:["t"]}},
    {id:"older",kind:"job",status:"completed",customer_id:"c",created_at:"2026-11-19T01:00:00Z",data:{}},
    {id:"invoice",kind:"invoice",status:"paid",customer_id:"c",created_at:"2026-11-20T01:00:00Z",data:{paid_cents:4000}},
  ];
  const records = examples.map(row=>({
    title:"Synthetic work",status:"active",customer_id:null,location_id:null,assignee_id:null,parent_id:null,
    starts_at:null,ends_at:null,hold_until:null,amount_cents:0,version:1,
    created_at:"2026-11-27T08:00:00Z",updated_at:"2026-11-27T08:00:00Z",...row,
  })) as import("../lib/model").AppRecord[];
  assert.deepEqual(byTechnician(dispatchJobs(records,"2026-12-01","America/Los_Angeles"),"t").map(row=>row.id),["new"]);
});

test("Twilio sends a form request and separates accepted, retryable, and unknown results", async (t) => {
  const environment = {
    APP_URL: "https://example.invalid",
    TWILIO_ACCOUNT_SID: "AC" + "0".repeat(32),
    TWILIO_AUTH_TOKEN: "synthetic-webhook-token",
    TWILIO_API_KEY: "SK" + "0".repeat(32),
    TWILIO_API_SECRET: "synthetic-api-secret",
    TWILIO_PHONE_NUMBER: "+14155550120",
  };
  const previous = Object.fromEntries(Object.keys(environment).map((key) => [key, process.env[key]]));
  Object.assign(process.env, environment);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const job = {
    id: "54fa5f34-1ccb-47c1-8a91-939f98a43607",
    recipient: "+14155550113",
    body: "A & B. Reply STOP to opt out.",
  };
  assert.throws(() => prepareTwilioSms({ ...job, body: "x".repeat(1601) }), /1,600 characters/);
  const message = prepareTwilioSms(job);
  const sid = "SM" + "1".repeat(32);
  let response: Response | Error = Response.json({ sid, status: "queued" }, { status: 201 });
  const fetchMock = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.twilio.com/2010-04-01/Accounts/" + environment.TWILIO_ACCOUNT_SID + "/Messages.json");
    assert.equal(init.method, "POST");
    assert.equal(new Headers(init.headers).get("Authorization"),
      "Basic " + Buffer.from(environment.TWILIO_API_KEY + ":" + environment.TWILIO_API_SECRET).toString("base64"));
    assert.deepEqual(Object.fromEntries(new URLSearchParams(String(init.body))), {
      From: environment.TWILIO_PHONE_NUMBER,
      To: job.recipient,
      Body: job.body,
      StatusCallback: environment.APP_URL + "/api/webhooks/twilio/status?job=" + job.id,
    });
    if (response instanceof Error) throw response;
    return response;
  });

  assert.deepEqual(await submitTwilioSms(message), { status: "sent", id: sid, error: null });
  response = new Response(null, { status: 429 });
  assert.equal((await submitTwilioSms(message)).status, "retry");
  response = new Response(null, { status: 400 });
  assert.equal((await submitTwilioSms(message)).status, "failed");
  response = new Response(null, { status: 503 });
  assert.equal((await submitTwilioSms(message)).status, "unconfirmed");
  response = new Error("Synthetic connection failure");
  assert.equal((await submitTwilioSms(message)).status, "unconfirmed");
  assert.equal(fetchMock.mock.callCount(), 5);
});

test("Twilio consent uses the verified inbound Message resource time", async (t) => {
  const environment = {
    INTEGRATIONS_MODE: "live",
    TWILIO_ACCOUNT_SID: "AC" + "0".repeat(32),
    TWILIO_AUTH_TOKEN: "synthetic-webhook-token",
    TWILIO_API_KEY: "SK" + "0".repeat(32),
    TWILIO_API_SECRET: "synthetic-api-secret",
    TWILIO_PHONE_NUMBER: "+14155550120",
  };
  const previous = Object.fromEntries(Object.keys(environment).map((key) => [key, process.env[key]]));
  Object.assign(process.env, environment);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const message = {
    sid: "SM" + "1".repeat(32),
    account_sid: environment.TWILIO_ACCOUNT_SID,
    direction: "inbound",
    from: "+14155550113",
    to: environment.TWILIO_PHONE_NUMBER,
    date_created: "Sun, 29 Nov 2026 10:25:00 +0000",
  };
  let response = Response.json(message);
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.twilio.com/2010-04-01/Accounts/" + message.account_sid + "/Messages/" + message.sid + ".json");
    assert.equal(init.method ?? "GET", "GET");
    assert.equal(new Headers(init.headers).get("Authorization"),
      "Basic " + Buffer.from(environment.TWILIO_API_KEY + ":" + environment.TWILIO_API_SECRET).toString("base64"));
    return response;
  });

  assert.equal(await twilioInboundMessageTime(message.sid, message.from), "2026-11-29T10:25:00.000Z");
  response = Response.json({ ...message, to: "+14155550121" });
  assert.equal(await twilioInboundMessageTime(message.sid, message.from), null);
  response = Response.json({ ...message, date_created: null });
  assert.equal(await twilioInboundMessageTime(message.sid, message.from), null);
  response = new Response(null, { status: 503 });
  assert.equal(await twilioInboundMessageTime(message.sid, message.from), null);
});

test("a guest estimate shows the reviewed version and configured terms", async () => {
  const {portalView}=await import("../lib/intake");
  const record=sampleRecord({kind:"estimate",status:"sent",version:4,
    data:{document_terms:"Payment due upon completion.",document_footer:"Thank you.",valid_until:"2099-01-01",timezone:"America/Los_Angeles"}});
  const view=await portalView({} as Parameters<typeof portalView>[0],record);
  assert.equal(view.version,4);
  assert.equal(view.data.document_terms,"Payment due upon completion.");
  assert.equal(view.data.document_footer,"Thank you.");
  assert.equal(view.canAccept,true);
});

test("estimate expiry follows the local calendar day",async()=>{
  const {portalView}=await import("../lib/intake");
  const row=sampleRecord({kind:"estimate",status:"sent",data:{valid_until:"2026-12-22",timezone:"America/Los_Angeles"}});
  const db={} as Parameters<typeof portalView>[0];
  assert.equal((await portalView(db,row,new Date("2026-12-23T07:59:00Z"))).canAccept,true);
  assert.equal((await portalView(db,row,new Date("2026-12-23T08:00:00Z"))).canAccept,false);
});

test("quote intake rejects private fields and blank required details before elevated access",async()=>{
  const base={requestId:randomUUID(),mode:"request",name:"Synthetic",email:"synthetic@example.test",phone:"",smsConsent:false,waitlist:false};
  await assert.rejects(submitIntake({...base,data:{address:" ",notes:"Repair"}}),{status:400});
  await assert.rejects(submitIntake({...base,data:{address:"Synthetic address",notes:" ",customer:randomUUID()}}),{status:400});
});

test("SMS permission is valid only for the consented phone and provenance",async()=>{
  const {validSmsConsent}=await import("../lib/validation");
  const data={phone:"+14155550110",sms_consent:true,sms_consent_phone:"+14155550110",
    sms_consent_at:"2026-12-22T00:00:00Z",sms_consent_source:"operator",sms_consent_subject:"Synthetic"};
  assert.equal(validSmsConsent(data),true);
  assert.equal(validSmsConsent({...data,phone:"+14155550111"}),false);
  assert.equal(validSmsConsent({...data,sms_consent_at:null}),false);
});

test("public search eligibility requires explicit identity, canonical HTTPS host and production context",async()=>{
  const {publicSiteConfig}=await import("../lib/public-site");
  const env={NODE_ENV:"production",PUBLIC_SITE_INDEXABLE:"true",PUBLIC_BUSINESS_NAME:"Synthetic Service Company",APP_URL:"https://service.example.com"};
  assert.equal(publicSiteConfig("service.example.com",{}).indexable,false);
  assert.equal(publicSiteConfig("service.example.com",env).canonical,"https://service.example.com/");
  for(const configuration of [
    {...env,INTEGRATIONS_MODE:"demo"},{...env,VERCEL_ENV:"preview"},{...env,PUBLIC_BUSINESS_NAME:""},
    {...env,APP_URL:"http://service.example.com"},{...env,APP_URL:"https://service.example.com/path"},
    {...env,PUBLIC_SITE_INDEXABLE:"false"},
  ]) assert.equal(publicSiteConfig("service.example.com",configuration).indexable,false);
  assert.equal(publicSiteConfig("preview.example.com",env).indexable,false);
});

test("phone normalization rejects letters and invalid international prefixes",()=>{
  assert.equal(e164("abc4155550123"),"");
  assert.equal(e164("+01234567"),"");
  assert.equal(e164("+44 7700 900123"),"+447700900123");
});
