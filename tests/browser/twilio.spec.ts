import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import twilio from "twilio";
import { admin, appOrigin, first, integrationsMode, must } from "../../lib/database";
import { definition } from "../../lib/definition";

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

test("a signed Twilio STOP is recorded and blocks new texts", async ({ page }) => {
  const db = demoDatabase();
  const phone = "+14155550101";
  const reply = await postTwilio(page, "/api/webhooks/twilio/sms", {
    MessageSid: newSid("SM"),
    From: phone,
    To: process.env.TWILIO_PHONE_NUMBER!,
    Body: "STOP",
  });
  expect(reply.ok(), await reply.text()).toBeTruthy();
  expect(reply.headers()["content-type"]).toContain("text/xml");
  expect(await reply.text()).toContain("<Response/>");
  const optOut = first(must(await db.from("app_sms_opt_out").select("phone").eq("phone", phone).single()));
  expect(optOut.phone).toBe(phone);

  if (definition.slug === "tour-booking" || definition.slug === "studio-booking") return;
  await page.goto("/sign-in");
  await page.getByLabel("Email", { exact: true }).fill(fixture.ownerEmail);
  await page.getByLabel("Password", { exact: true }).fill(fixture.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible({ timeout: 30000 });
  const result = await page.request.post("/api/message", {
    data: { id: fixture.ids.primary, channel: "sms", subject: "Synthetic update", body: "Test only." },
  });
  expect(result.status()).toBe(409);
  expect((await result.json()).code).toBe("CONSENT");
});

test("signed Twilio callbacks settle delivery once and attach replies to the record", async ({ page }) => {
  const db = demoDatabase();
  const recordId = fixture.ids.primary ?? fixture.ids.otherRecord ?? fixture.ids.offer;
  const recipient = "+14155550113";
  const line = process.env.TWILIO_PHONE_NUMBER!;
  const job = first(must(await db.from("app_messages").insert({
    record_id: recordId, channel: "sms", recipient, subject: "Synthetic outbound SMS",
    body: "Test only.", status: "unconfirmed",
  }).select("id").single()));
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
