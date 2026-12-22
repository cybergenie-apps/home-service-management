import { z } from "zod";
import type { AppRecord, Entity, Field, LineItem, RecordData, RecordDraft } from "./model";
import { numberValue } from "./model";

export class AppError extends Error {
  constructor(message: string, readonly status = 400, readonly code = "INPUT") {
    super(message);
  }
}

export function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  throw new AppError(result.error.issues[0]?.message ?? "Check the form and try again.");
}

export const uuid = z.uuid();
export const draftSchema = z.object({
  id: uuid.optional(),requestId:uuid.optional(),occurrence:z.object({plan:uuid,due:z.string().date().refine(value=>!value.startsWith("0000-")),version:z.number().int().positive()}).optional(),
  kind: z.string().min(2).max(40),
  title: z.string().trim().min(1, "Enter a record name.").max(180),
  status: z.string().min(2).max(40).optional(),
  version: z.number().int().nonnegative().optional(),
  data: z.record(z.string(), z.unknown()).optional(),
}).refine(draft=>!draft.id||(!draft.requestId&&!draft.occurrence),"Use a creation attempt only for a new record.");
export const intakeSchema = z.object({
  requestId: uuid,
  mode: z.string().min(2).max(40),
  title: z.string().trim().max(180).optional(),
  offer: uuid.optional(),
  data: z.record(z.string(), z.unknown()).default({}),
  name: z.string().trim().min(1, "Enter your name.").max(120),
  email: z.email("Enter a valid email.").max(254).transform((value) => value.toLowerCase()),
  phone: z.string().trim().max(40).default(""),
  smsConsent: z.boolean().default(false),
  waitlist: z.boolean().default(false),
  passToken: z.string().max(150).optional(),
}).strict();
export type IntakeInput = z.infer<typeof intakeSchema>;

const datePattern = /^(\d{4})-(\d{2})-(\d{2})$/;
const localPattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;
const instantPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

export function assertZone(input: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: input });
    return input;
  } catch {
    throw new AppError("Use an IANA time zone such as America/Los_Angeles.");
  }
}

function asLocal(instant: number, zone: string) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone, year:"numeric", month:"2-digit", day:"2-digit",
    hour:"2-digit", minute:"2-digit", second:"2-digit", hourCycle:"h23",
  });
  const parts = Object.fromEntries(formatter.formatToParts(instant).map(({type,value}) => [type,value]));
  return parts.year + "-" + parts.month + "-" + parts.day + "T" +
    parts.hour + ":" + parts.minute + ":" + parts.second;
}

export function localInput(iso: string, zone: string) {
  const value = Date.parse(iso);
  return Number.isFinite(value) ? asLocal(value, zone).slice(0, 16) : "";
}

export function toInstant(value: string, zone: string) {
  if (instantPattern.test(value) && Number.isFinite(Date.parse(value))) {
    return new Date(value).toISOString();
  }
  const match = localPattern.exec(value);
  if (!match) throw new AppError("Enter a valid date and time.");
  const base = Date.parse(value.length === 16 ? value + ":00Z" : value + "Z");
  if (!Number.isFinite(base)) throw new AppError("Enter a valid date and time.");
  const local = new Date(base).toISOString().slice(0, 19);
  if (local !== value.padEnd(19, ":00")) throw new AppError("Enter a valid calendar date.");
  const day = 86400000;
  const candidates = new Set<number>();
  for (const sample of [base - day, base, base + day]) {
    const offset = Date.parse(asLocal(sample, zone) + "Z") - sample;
    const instant = base - offset;
    if (asLocal(instant, zone) === local) candidates.add(instant);
  }
  if (candidates.size === 0) {
    throw new AppError("This time does not occur in the selected time zone. Choose another time.");
  }
  // For a fall-back overlap use the earlier occurrence. ISO timestamps can specify either offset.
  return new Date(Math.min(...candidates)).toISOString();
}

function validDate(value: string, label: string) {
  const parsed = Date.parse(value + "T00:00:00Z");
  if (!datePattern.test(value) || value.startsWith("0000-") || !Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0,10) !== value) {
    throw new AppError(label + " must be a valid calendar date.");
  }
  return value;
}

export function moneyCents(value: unknown, label = "Amount") {
  const input = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  if (input === "") return 0;
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(input)) {
    throw new AppError(label + " must be a non-negative USD amount with up to two decimals.");
  }
  const [dollars, pennies = ""] = input.split(".");
  return Number(dollars) * 100 + Number(pennies.padEnd(2,"0"));
}

export function centsInput(value: number) {
  return (value / 100).toFixed(2);
}

function parseLineItems(input: unknown): LineItem[] {
  const rows = parse(z.array(z.object({
    description: z.string().trim().min(1).max(200),
    quantity: z.coerce.number().int().min(1).max(10000),
    price: z.union([z.number(),z.string()]),
  })).max(40,"Keep each document to at most 40 line items."), input);
  return rows.map(({description,quantity,price}) => ({description,quantity,unit_cents:moneyCents(price,"Unit price")}));
}

function inputForField(field: Field, value: unknown, zone: string) {
  if (field.type === "toggle") return value === true || value === "true";
  if (field.type === "references") return [...new Set(parse(z.array(uuid).max(30), value ?? []))];
  if (field.type === "lines") return parseLineItems(value ?? []);
  if (field.type === "money") return moneyCents(value,field.label);
  if (value === "" || value === null || value === undefined) {
    if (field.required) throw new AppError(field.label + " is required.");
    return null;
  }
  switch (field.type) {
    case "reference":
    case "person":
      return parse(uuid, value);
    case "integer":
    case "percent": {
      if (typeof value !== "number" && typeof value !== "string") throw new AppError(field.label + " must be a number.");
      const numeric = Number(value);
      const min = field.min ?? 0;
      const max = field.max ?? (field.type === "percent" ? 100 : 10000);
      if (!Number.isFinite(numeric) || numeric < min || numeric > max ||
        (field.type === "integer" && !Number.isInteger(numeric))) {
        throw new AppError(field.label + " must be from " + min + " to " + max + ".");
      }
      return numeric;
    }
  }
  const str = parse(z.string().trim().max(field.type === "textarea" ? 6000 : 300),value);
  if(field.required&&!str) throw new AppError(field.label+" is required.");
  if (field.type === "datetime") return toInstant(str,zone);
  if (field.type === "date") return validDate(str,field.label);
  if (field.type === "email") return parse(z.email("Enter a valid email."),str.toLowerCase());
  if (field.type === "phone" && !/^[+0-9().\s-]{7,35}$/.test(str)) {
    throw new AppError("Enter a phone number such as +14155550123.");
  }
  if (field.type === "select" && !field.choices?.includes(str)) {
    throw new AppError("Choose a valid option for " + field.label + ".");
  }
  if (field.key === "timezone") return assertZone(str);
  return str;
}

export function normalizeDraft(entity: Entity, draft: RecordDraft, zone: string, previous?: Pick<AppRecord,"data">): RecordData {
  const output: RecordData = { ...previous?.data };
  for (const field of entity.fields) {
    const value = draft.data?.[field.key];
    if (value === undefined && previous?.data[field.key] !== undefined) continue;
    output[field.key] = inputForField(field, value ?? (value === null ? null : field.default), zone);
  }
  if (entity.key !== "location") output.timezone = zone;
  return output;
}

export function fieldToDraft(field: Field, value: unknown): unknown {
  if (field.type === "money") return centsInput(numberValue(value));
  if (field.type === "lines" && Array.isArray(value)) {
    return (value as LineItem[]).map((line) => ({...line, price:centsInput(line.unit_cents)}));
  }
  return value;
}

export function totalAmount(data: RecordData, forced?: number) {
  const lines = data.line_items as LineItem[] | undefined;
  const subtotal = forced ?? (lines?.length ? lines.reduce((sum,line) => sum + line.unit_cents * line.quantity,0) : numberValue(data.amount));
  const discount = Math.min(subtotal, numberValue(data.discount));
  const taxable = subtotal - discount;
  const tax = Math.round(taxable * numberValue(data.tax_percent) / 100);
  const total = taxable + tax + numberValue(data.fees);
  if (!Number.isSafeInteger(total) || total < 0 || total > 99999999) {
    throw new AppError("The total exceeds the supported USD range.");
  }
  return total;
}

export function e164(input: string) {
  const value=input.trim();
  if(!/^\+?[0-9().\s-]+$/.test(value))return "";
  const digits=value.replace(/\D/g,"");
  if(digits.length===10&&!value.startsWith("+"))return "+1"+digits;
  if(digits.length===11&&digits.startsWith("1")||value.startsWith("+")&&/^[1-9]\d{7,14}$/.test(digits))return "+"+digits;
  return "";
}

export function validSmsConsent(data:RecordData) {
  const phone=e164(typeof data.phone==="string"?data.phone:"");
  return !!phone&&data.sms_consent===true&&data.sms_consent_phone===phone&&
    typeof data.sms_consent_at==="string"&&!!data.sms_consent_source&&!!data.sms_consent_subject;
}
