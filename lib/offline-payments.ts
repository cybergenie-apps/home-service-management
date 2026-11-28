import { z } from "zod";
import { admin, first, must } from "./database";
import type { AppRecord, Profile } from "./model";
import { stringValue } from "./model";
import { allowedPayments } from "./payment-rules";
import { assertManager, assertReader, defaultZone, entityFor, recordById } from "./records";
import { AppError, moneyCents, parse, toInstant, uuid } from "./validation";

export async function offlinePayment(input: unknown, profile: Profile) {
  assertManager(profile);
  const body = parse(z.object({
    id:uuid,
    request:uuid,
    amount:z.string().trim().min(1).max(15),
    tender:z.enum(["cash","check","bank","other"]),
    received:z.string().date(),
    reference:z.string().trim().max(180),
  }),input);
  const db = admin();
  const row = await recordById(db,body.id);
  assertReader(profile,row);
  if (!["invoice","sale","pass","reservation"].includes(row.kind)) throw new AppError("This record does not accept offline payments.",409);
  const previous = must(await db.from("app_payments").select("id,purpose").eq("id",body.request).maybeSingle());
  const rule = allowedPayments(entityFor(row.kind),row)[0];
  if (!previous && (!rule || row.kind==="pass" && row.data.period!=="once")) {
    throw new AppError("Open an invoice or one-time purchase before recording an offline payment.",409);
  }
  const received = toInstant(body.received+"T12:00",stringValue(row.data.timezone) || defaultZone);
  return first(must(await db.rpc("app_record_offline_payment",{
    p_actor:profile.id,p_record:row.id,p_key:body.request,p_amount:moneyCents(body.amount),
    p_tender:body.tender,p_note:body.reference,p_received:received,
    p_purpose:rule?.purpose ?? previous?.purpose,p_target:rule?.target ?? null,
  })) as AppRecord | AppRecord[]);
}

export async function reverseOfflinePayment(input: unknown,profile:Profile) {
  assertManager(profile);
  const body = parse(z.object({id:uuid,payment:uuid,reason:z.string().trim().min(2).max(400)}),input);
  const db = admin();
  assertReader(profile,await recordById(db,body.id));
  return first(must(await db.rpc("app_reverse_offline_payment",{
    p_actor:profile.id,p_record:body.id,p_payment:body.payment,p_reason:body.reason,
  })) as AppRecord | AppRecord[]);
}
