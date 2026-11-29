import twilio from "twilio";
import { appOrigin, integrationsMode } from "./database";
import { AppError } from "./validation";

const phonePattern = /^\+[1-9]\d{7,14}$/;
const accountPattern = /^AC[0-9a-f]{32}$/i;
const messagePattern = /^(SM|MM)[0-9a-f]{32}$/i;

export const smsBodyLimit = 1600;

export function isTwilioMessageSid(value: unknown): value is string {
  return typeof value === "string" && messagePattern.test(value);
}

function twilioLine() {
  const accountSid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const phone = process.env.TWILIO_PHONE_NUMBER?.trim();
  if (!accountSid || !accountPattern.test(accountSid) || !phone || !phonePattern.test(phone)) {
    throw new AppError("Set the Twilio account SID and business number in E.164 format.", 503, "CONFIG");
  }
  const authToken = process.env.TWILIO_AUTH_TOKEN?.trim();
  if (!authToken) throw new AppError("Set the Twilio Auth Token to verify webhooks.", 503, "CONFIG");
  return { accountSid, phone, authToken };
}

function twilioMessagesApi(accountSid: string) {
  const key = process.env.TWILIO_API_KEY?.trim();
  const secret = process.env.TWILIO_API_SECRET?.trim();
  if (!key || !/^SK[0-9a-f]{32}$/i.test(key) || !secret) {
    throw new AppError("Set the Twilio API key SID and secret to use SMS.", 503, "CONFIG");
  }
  return {
    url: "https://api.twilio.com/2010-04-01/Accounts/" + accountSid + "/Messages",
    authorization: "Basic " + Buffer.from(key + ":" + secret).toString("base64"),
  };
}

export function prepareTwilioSms(job: { id: string; recipient: string; body: string }) {
  const { accountSid, phone } = twilioLine();
  const { url, authorization } = twilioMessagesApi(accountSid);
  if (!phonePattern.test(job.recipient)) throw new AppError("Use a valid mobile number for SMS.");
  if (job.body.length > smsBodyLimit) throw new AppError("SMS can contain up to 1,600 characters.");

  const callback = new URL("/api/webhooks/twilio/status", appOrigin());
  callback.searchParams.set("job", job.id);
  return {
    url: url + ".json",
    init: {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: authorization,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        From: phone, To: job.recipient, Body: job.body, StatusCallback: callback.toString(),
      }),
    } satisfies RequestInit,
  };
}

export async function twilioInboundMessageTime(messageSid: string, from: string): Promise<string | null> {
  const mode = integrationsMode();
  if (mode === "demo") return new Date().toISOString();
  if (mode !== "live" || !isTwilioMessageSid(messageSid)) return null;

  try {
    const { accountSid, phone } = twilioLine();
    const { url, authorization } = twilioMessagesApi(accountSid);
    const response = await fetch(url + "/" + messageSid + ".json", {
      headers: { Authorization: authorization },
      redirect: "error",
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) return null;
    const message = await response.json() as {
      sid?: string;
      account_sid?: string;
      direction?: string;
      from?: string;
      to?: string;
      date_created?: string;
    } | null;
    if (message?.sid !== messageSid || message.account_sid !== accountSid ||
        message.direction !== "inbound" || message.from !== from || message.to !== phone) return null;
    const receivedAt = typeof message.date_created === "string" ? Date.parse(message.date_created) : NaN;
    return Number.isFinite(receivedAt) ? new Date(receivedAt).toISOString() : null;
  } catch {
    return null;
  }
}

type SmsSubmission = {
  status: "sent" | "retry" | "failed" | "unconfirmed";
  id: string | null;
  error: string | null;
};

export const unconfirmedSmsNote = "Twilio acceptance is unconfirmed. Check Twilio Messaging logs before sending again.";

export async function submitTwilioSms(message: ReturnType<typeof prepareTwilioSms>): Promise<SmsSubmission> {
  const uncertain = { status: "unconfirmed", id: null, error: unconfirmedSmsNote } as const;
  try {
    const response = await fetch(message.url, { ...message.init, signal: AbortSignal.timeout(12000) });
    // Twilio documents that requests it rejects with 429 have not been processed.
    if (response.status === 429) return { status: "retry", id: null, error: "Twilio rate limited the message." };
    if (response.status >= 500 || response.status === 408) return uncertain;
    if (!response.ok) {
      return { status: "failed", id: null, error: "Twilio rejected the SMS (HTTP " + response.status + ")." };
    }
    const result = await response.json() as { sid?: unknown; status?: unknown } | null;
    if (!isTwilioMessageSid(result?.sid)) return uncertain;
    if (["failed", "undelivered", "canceled"].includes(String(result.status))) {
      return { status: "failed", id: result.sid, error: "Twilio could not send the SMS." };
    }
    return { status: "sent", id: result.sid, error: null };
  } catch {
    return uncertain;
  }
}

export async function readTwilioWebhook(request: Request) {
  if (integrationsMode() === "disabled") throw new AppError("Twilio integrations are disabled.", 503, "CONFIG");
  const { accountSid, phone, authToken } = twilioLine();
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/x-www-form-urlencoded") {
    throw new AppError("Expected a Twilio form webhook.");
  }
  const raw = await request.text();
  if (raw.length > 64000) throw new AppError("Request too large.", 413);
  const form = new URLSearchParams(raw);
  const fields = Object.fromEntries(form);
  if (Object.keys(fields).length !== form.size) throw new AppError("Duplicate Twilio form fields.");
  const url = new URL(request.url);
  // Twilio signs the configured public URL, including any encoded query string.
  const callbackUrl = appOrigin() + url.pathname + url.search;
  const signature = request.headers.get("x-twilio-signature") ?? "";
  if (!signature || !twilio.validateRequest(authToken, signature, callbackUrl, fields)) {
    throw new AppError("Invalid Twilio signature.", 400, "SIGNATURE");
  }
  if (fields.AccountSid !== accountSid) throw new AppError("Unexpected Twilio account.", 403);
  return { fields, phone, url };
}

export function twilioXml(body: string) {
  return new Response(body, { headers: { "Content-Type": "text/xml; charset=utf-8" } });
}

export async function handleTwilioVoice(request: Request) {
  const { fields, phone } = await readTwilioWebhook(request);
  if (fields.To !== phone || fields.Direction !== "inbound" || !/^CA[0-9a-f]{32}$/i.test(fields.CallSid ?? "")) {
    throw new AppError("Unexpected Twilio inbound call.", 400);
  }
  const response = new twilio.twiml.VoiceResponse();
  const forwardTo = process.env.TWILIO_VOICE_FORWARD_TO?.trim();
  if (!forwardTo) {
    response.reject();
  } else {
    if (!phonePattern.test(forwardTo) || forwardTo === phone) {
      throw new AppError("Set a different E.164 phone number as the Twilio forwarding destination.", 503, "CONFIG");
    }
    response.dial({ answerOnBridge: true, timeout: 25 }, forwardTo);
  }
  return twilioXml(response.toString());
}
