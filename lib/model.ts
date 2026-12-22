export type Role = "owner" | "manager" | "staff" | "vendor" | "customer" | "technician";

export type Profile = {
  id: string;
  name: string;
  role: Role;
  location_id: string | null;
  customer_id: string | null;
  active: boolean;
};

export type LineItem = { description: string; quantity: number; unit_cents: number };
export type FieldValue = string | number | boolean | string[] | LineItem[] | null;
export type RecordData = Record<string, FieldValue>;

export type AppRecord = {
  id: string;
  kind: string;
  title: string;
  status: string;
  data: RecordData;
  customer_id: string | null;
  location_id: string | null;
  assignee_id: string | null;
  parent_id: string | null;
  starts_at: string | null;
  ends_at: string | null;
  hold_until: string | null;
  amount_cents: number;
  version: number;
  access_generation?: string;
  access_changed_at?:string;
  operation_reused?:boolean;
  created_at: string;
  updated_at: string;
};

export type RecordDraft = {
  id?: string;
  requestId?:string;
  occurrence?:{plan:string;due:string;version:number};
  kind: string;
  title: string;
  status?: string;
  version?: number;
  data?: Record<string, unknown>;
};

export type EventRow = {
  id: number;
  type: string;
  actor_id: string | null;
  detail: Record<string, unknown>;
  created_at: string;
};

export type FileRow = { id: string; filename: string; mime: string; created_at: string };
export type MessageRow = {
  id: string;
  record_id: string;
  channel: "email" | "sms";
  recipient: string;
  subject: string;
  body: string;
  status: string;
  due_at: string;
  leased_at: string | null;
  submitted_at?:string|null;
  last_error: string | null;
  provider_id: string | null;
  attempts: number;
  document_snapshot?:AppRecord[]|null;
  document_cc?:string|null;
  recipient_customer_id?:string|null;
  record_generation?:string|null;
  contact_generation?:string|null;
  portal_expires_at?:string|null;
  document_expires_at?:string|null;
  workflow_guard?:RecordData|null;
  delivery_history?:{attempt:number;status:string;error:string|null}[];
};
export type Charge = {
  id: string;
  record_id: string;
  purpose: PaymentPurpose;
  amount: number;
  currency: "usd";
  status: "open" | "paid" | "void" | "issue" | "refunded";
  period: "month" | "year" | null;
  provider_checkout: string | null;
  provider_intent: string | null;
  provider_subscription: string | null;
  checkout_url: string | null;
  checkout_tracked?:boolean;
  reconciliation_note?:string|null;
  refund_request?:{id:string;requested_amount:number|null;amount:number;status:string}|null;
  refunded: number;
  tender?: "stripe"|"cash"|"check"|"bank"|"other";
  reference?: string | null;
  created_at: string;
  paid_at: string | null;
};

export const paymentPurposes = ["deposit", "balance", "invoice", "booking", "membership", "class"] as const;
export type PaymentPurpose = (typeof paymentPurposes)[number];

export type Field = {
  key: string;
  label: string;
  type: "text" | "textarea" | "email" | "phone" | "date" | "datetime" | "integer" |
    "money" | "percent" | "toggle" | "select" | "reference" | "references" | "person" | "lines";
  required?: boolean;
  choices?: readonly string[];
  target?: string;
  hint?: string;
  default?: FieldValue;
  min?: number;
  max?: number;
};

export type Reserve = {
  states: readonly string[];
  resources?: string;
  resource?: string;
  occurrence?: string;
  inheritResources?: string;
  quantity?: string;
  holding?: readonly string[];
  minutes?: number;
};

export type PaymentRule = {
  purpose: PaymentPurpose;
  label: string;
  states: readonly string[];
  amount: "full" | "deposit" | "balance";
  target?: string;
  period?: string;
};

export type Conversion = {
  label: string;
  target: string;
  when: readonly string[];
  status?: string;
  copy: Record<string,string>;
};

export type DocumentMode = "Proposal" | "Invoice" | "Banquet event order" | "Work order" | "Manifest" | "Roster";

export type Entity = {
  key: string;
  label: string;
  plural: string;
  description: string;
  icon: string;
  section: "operations" | "people" | "configure";
  states: readonly string[];
  flow?: Record<string, readonly string[]>;
  fields: readonly Field[];
  parent?: string;
  reserve?: Reserve;
  payments?: readonly PaymentRule[];
  document?: DocumentMode;
  expose?: readonly string[];
  guestAccept?: { from: string; to: string; label: string };
  guestCancel?: readonly string[];
  conversion?: readonly Conversion[];
};

export type Intake = {
  key: string;
  label: string;
  description: string;
  button: string;
  kind: string;
  status: string;
  fields: readonly string[];
  catalog?: string;
  catalogLabel?: string;
  catalogFields?: readonly string[];
  copy?: Record<string, string>;
  catalogRef?: string;
  title?: string;
  futureOnly?: boolean;
  waitlist?: boolean;
  pass?: boolean;
};

export type AppDefinition = {
  slug: string;
  title: string;
  headline: string;
  summary: string;
  workspaceIntro: string;
  accent: string;
  focus: readonly string[];
  metrics: readonly { label: string; kind: string; states: readonly string[]; icon: string }[];
  entities: readonly Entity[];
  intake: readonly Intake[];
};

export type PublicOffer = {
  id: string;
  title: string;
  starts_at: string | null;
  ends_at: string | null;
  description: string | null;
  amount_cents: number;
  detail: RecordData;
};

export type PortalView = {
  id: string;
  version: number;
  title: string;
  kind: string;
  status: string;
  amount_cents: number;
  paid_cents: number;
  hold_until: string | null;
  starts_at: string | null;
  ends_at: string | null;
  data: RecordData;
  canAccept: boolean;
  canCancel: boolean;
  canMessage: boolean;
  canWaive: boolean;
  signature?: string;
  reviewDigest?:string;
  payments: { purpose: PaymentPurpose; label: string; amount: number }[];
};

export const closedStates = new Set(["archived","cancelled","void","expired","refunded","declined","ended"]);
export const operatorRoles = new Set<Role>(["owner","manager","staff"]);

export function isOperator(profile: Profile) {
  return operatorRoles.has(profile.role);
}

export function stringValue(input: unknown) {
  return typeof input === "string" ? input : "";
}
export function numberValue(input: unknown) {
  return typeof input === "number" && Number.isFinite(input) ? input : 0;
}
export function valueArray(input: unknown): string[] {
  return Array.isArray(input) ? input.filter((value): value is string => typeof value === "string") : [];
}

export function labelFor(value: string) {
  return value.replaceAll("_", " ").replace(/^\w/, (letter) => letter.toUpperCase());
}

export function allowedStates(entity: Entity, status: string): readonly string[] {
  if (entity.flow) return [status, ...(entity.flow[status] ?? [])];
  return entity.states.includes(status) ? entity.states : [status];
}

export function canView(profile: Profile, record: AppRecord) {
  if (profile.role === "owner" || profile.role === "manager") return true;
  if (profile.role === "staff") return !profile.location_id || profile.location_id === record.location_id;
  if (profile.role === "technician") return record.kind==="job" && record.assignee_id===profile.id;
  if (profile.role === "vendor") return record.assignee_id === profile.id;
  return !!profile.customer_id && (record.id === profile.customer_id || record.customer_id === profile.customer_id);
}
