import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import twilio from "twilio";
import { admin, appOrigin, first, integrationsMode, must } from "../../lib/database";
import { processMessages } from "../../lib/messages";

const fixture = JSON.parse(readFileSync("artifacts/demo.json", "utf8")) as {
  ids: Record<string, string>;
  ownerEmail: string;
  password: string;
};
const newSid = (prefix: string) => prefix + randomUUID().replaceAll("-", "");

function demoDatabase() {
  if (integrationsMode() !== "demo") throw new Error("Twilio browser tests require disposable local Supabase.");
  return admin();
}

async function postTwilio(page: Page, path: string, values: Record<string, string>) {
  const form = { AccountSid: process.env.TWILIO_ACCOUNT_SID!, ...values };
  const signature = twilio.getExpectedTwilioSignature(process.env.TWILIO_AUTH_TOKEN!, appOrigin() + path, form);
  return page.request.post(path, { form, headers: { "X-Twilio-Signature": signature } });
}

test("Twilio STOP blocks SMS and verified START preserves the app consent requirement", async ({ page }) => {
  const db = demoDatabase();
  const phone = "+14155550119";
  const customerId = randomUUID();
  const recordId = randomUUID();
  const sms = { From: phone, To: process.env.TWILIO_PHONE_NUMBER! };
  const stop = newSid("SM");
  const start = newSid("SM");
  const nextStop = newSid("SM");
  const sample = first(must(await db.from("app_records").select("kind,status").eq("id",fixture.ids.otherRecord).single()));
  const queueText = () => page.request.post("/api/message", {
    data: { id: recordId, channel: "sms", subject: "Synthetic update", body: "Test only.", link: false },
  });
  const expectBlocked = async () => {
    const result = await queueText();
    expect(result.status()).toBe(409);
    expect((await result.json()).code).toBe("CONSENT");
  };
  const receive = async (messageSid: string, body: string, keyword: Record<string,string> = {}) => {
    const result = await postTwilio(page, "/api/webhooks/twilio/sms", { ...sms, MessageSid: messageSid, Body: body, ...keyword });
    expect(result.ok(), await result.text()).toBeTruthy();
    expect(result.headers()["content-type"]).toContain("text/xml");
    expect(await result.text()).toContain("<Response/>");
  };
  const contactConsent = (consent: boolean) => ({phone,sms_consent:consent,sms_consent_source:"operator",sms_consent_subject:fixture.ownerEmail});

  try {
    must(await db.from("app_records").insert({ id:customerId,kind:"customer",title:"SMS consent test contact",
      status:"active",data:contactConsent(true) }));
    must(await db.from("app_records").insert({ id:recordId,kind:sample.kind,title:"SMS consent test record",
      status:sample.status,customer_id:customerId,location_id:fixture.ids.site }));
    await receive(stop, "STOP", { OptOutType: "STOP" });
    const optOut = first(must(await db.from("app_sms_opt_out").select("active").eq("phone",phone).single()));
    expect(optOut.active).toBe(true);

    await page.goto("/sign-in");
    await page.getByLabel("Email", { exact: true }).fill(fixture.ownerEmail);
    await page.getByLabel("Password", { exact: true }).fill(fixture.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible({ timeout: 30000 });
    await expectBlocked();
    await receive(newSid("SM"), "START");
    await expectBlocked();

    must(await db.from("app_records").update({ data:contactConsent(false) }).eq("id",customerId));
    await receive(start, "START", { OptOutType: "START" });
    await expectBlocked();
    must(await db.from("app_records").update({ data:contactConsent(true) }).eq("id",customerId));
    const queued = await queueText();
    expect(queued.status(), await queued.text()).toBe(201);

    await receive(nextStop, "OPTOUT");
    await receive(start, "START", { OptOutType: "START" });
    await expectBlocked();
    await processMessages();
    const pendingText = first(must(await db.from("app_messages").select("status").eq("record_id",recordId).single()));
    expect(pendingText.status).toBe("suppressed");
  } finally {
    must(await db.from("app_sms_inbox").delete().eq("phone",phone));
    must(await db.from("app_messages").delete().eq("record_id",recordId));
    must(await db.from("app_records").delete().eq("id",recordId));
    must(await db.from("app_records").delete().eq("id",customerId));
    must(await db.from("app_sms_opt_out").delete().eq("phone",phone));
    must(await db.from("app_provider_events").delete().eq("provider","twilio_sms_consent").in("id",[stop,start,nextStop]));
  }
});

test("signed Twilio callbacks settle delivery once and attach replies to the record", async ({ page }) => {
  const db = demoDatabase();
  const recipient = "+14155550113";
  const line = process.env.TWILIO_PHONE_NUMBER!;
  const customer=first(must(await db.from("app_records").insert({kind:"customer",title:"Synthetic SMS recipient",status:"active",
    data:{phone:recipient}}).select("*").single()));
  const item=first(must(await db.from("app_records").insert({kind:"request",title:"Synthetic SMS request",status:"new",
    customer_id:customer.id}).select("*").single()));
  const recordId=item.id;
  const job = first(must(await db.from("app_messages").insert({
    record_id: recordId, channel: "sms", recipient, subject: "Synthetic outbound SMS",body:"Test only.",status:"unconfirmed",
    recipient_customer_id:customer.id,record_generation:item.access_generation,contact_generation:customer.access_generation,
    submitted_at:new Date().toISOString(),
  }).select("id").single()));
  let shared:string|undefined;
  try {
    const deliverySid = newSid("SM");
    const path = "/api/webhooks/twilio/status?job=" + job.id;
    const fields = { MessageSid: deliverySid, From: line, To: recipient };
    const delivered = await postTwilio(page, path, { ...fields, MessageStatus: "delivered" });
    expect(delivered.status(), await delivered.text()).toBe(204);
    const oldStatus = await postTwilio(page, path, { ...fields, MessageStatus: "sent" });
    expect(oldStatus.status(), await oldStatus.text()).toBe(204);
    const stored = must(await db.from("app_messages").select("provider_id,status").eq("id", job.id).single());
    expect(stored).toEqual({ provider_id: deliverySid, status: "delivered" });

    const inbound = { MessageSid: newSid("SM"), From: recipient, To: line, Body: "Thanks for the update." };
    for (let retry = 0; retry < 2; retry++) {
      const reply = await postTwilio(page, "/api/webhooks/twilio/sms", inbound);
      expect(reply.ok(), await reply.text()).toBeTruthy();
    }
    const received = must(await db.from("app_messages").select("record_id,status,body")
      .eq("dedup_key", "twilio:" + inbound.MessageSid).single());
    expect(received).toEqual({ record_id: recordId, status: "received", body: inbound.Body });
    shared=first(must(await db.from("app_records").insert({kind:"customer",title:"Another synthetic customer",status:"active",
      data:{phone:recipient}}).select("id").single())).id;
    const ambiguous={...inbound,MessageSid:newSid("SM"),Body:"Synthetic shared phone reply"};
    expect((await postTwilio(page,"/api/webhooks/twilio/sms",ambiguous)).ok()).toBeTruthy();
    expect(must(await db.from("app_messages").select("id").eq("dedup_key","twilio:"+ambiguous.MessageSid))).toEqual([]);
    expect(first(must(await db.from("app_sms_inbox").select("record_id").eq("provider_sid",ambiguous.MessageSid).single())).record_id).toBeNull();
  } finally {
    must(await db.from("app_sms_inbox").delete().eq("phone",recipient));
    must(await db.from("app_messages").delete().eq("record_id",recordId));
    must(await db.from("app_records").delete().eq("id",recordId));
    must(await db.from("app_records").delete().in("id",shared?[customer.id,shared]:[customer.id]));
  }
});

test("Twilio voice validates the request and forwards to the configured number", async ({ page }) => {
  demoDatabase();
  const path = "/api/webhooks/twilio/voice";
  const form = {
    To: process.env.TWILIO_PHONE_NUMBER!,
    From: "+14155550115",
    CallSid: newSid("CA"),
    Direction: "inbound",
  };
  const invalid = await page.request.post(path, { form });
  expect(invalid.status()).toBe(400);
  const result = await postTwilio(page, path, form);
  expect(result.ok(), await result.text()).toBeTruthy();
  expect(result.headers()["content-type"]).toContain("text/xml");
  const twiml = await result.text();
  expect(twiml).toContain("<Dial ");
  expect(twiml).toContain(">" + process.env.TWILIO_VOICE_FORWARD_TO + "</Dial>");
  expect(twiml).not.toContain(form.From);
});
