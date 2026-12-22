import type { Entity, Field } from "./model";

export const text = (key: string, label: string, required = false, hint?: string): Field =>
  ({ key, label, type: "text", required, hint });
export const note = (key: string, label: string, hint?: string): Field =>
  ({ key, label, type: "textarea", hint });
export const ref = (key: string, label: string, target: string, required = false): Field =>
  ({ key, label, type: "reference", target, required });
export const refs = (key: string, label: string, target: string, hint?: string): Field =>
  ({ key, label, type: "references", target, hint });
export const select = (key: string, label: string, choices: readonly string[], initial?: string): Field =>
  ({ key, label, type: "select", choices, default: initial });
export const count = (key: string, label: string, initial = 1, min = 1, max = 10000): Field =>
  ({ key, label, type: "integer", default: initial, min, max, required: true });
export const price = (key: string, label: string, initial = 0): Field =>
  ({ key, label, type: "money", default: initial, min: 0 });
export const toggle = (key: string, label: string, initial = false): Field =>
  ({ key, label, type: "toggle", default: initial });
export const date = (key: string, label: string, required = false): Field =>
  ({ key, label, type: "date", required });
export const time = (key: string, label: string, required = false): Field =>
  ({ key, label, type: "datetime", required });

export const email: Field = { key: "email", label: "Email", type: "email" };
export const phone: Field = { key: "phone", label: "Phone", type: "phone" };
export const consent:Field={...toggle("sms_consent","Permission to send transactional texts"),
  hint:"If the mobile number changes, save the new number and record its permission again."};
export const customer = ref("customer", "Customer", "customer");
export const location = ref("location", "Location", "location");
export const assignee: Field = { key: "assignee", label: "Assigned team member", type: "person" };
export const startEnd = [time("starts_at", "Starts at"), time("ends_at", "Ends at")] as const;
export const serviceLocation = [location, ...startEnd] as const;
export const amount = price("amount", "Total");
export const deposit = price("deposit", "Deposit");
export const publish = toggle("public", "Show on public booking page");
export const description = note("description", "Description");
export const lines: Field = { key: "line_items", label: "Line items", type: "lines" };
export const adjustmentFields = [
  { key: "tax_percent", label: "Tax percent", type: "percent", default: 0 } satisfies Field,
  price("fees", "Fees"), price("discount", "Discount"),
] as const;

export function contact(label = "Customer", plural = "Customers"): Entity {
  return {
    key:"customer", label, plural, description:"Keep contact details and communication preferences together.",
    section:"people", icon:"people", states:["active","archived"],
    fields:[email,phone,consent,text("company","Company"),note("address","Address"),note("notes","Internal notes")],
  };
}

export function site(label = "Location", plural = "Locations"): Entity {
  return {
    key:"location", label, plural, description:"Manage locations, local time zones, and operating details.",
    section:"configure", icon:"location", states:["active","archived"],
    fields:[text("timezone","Time zone",false,"Use an IANA name such as America/Los_Angeles."),note("address","Address"),description],
  };
}

export const activityFields = [location, description, price("amount","Base price"), adjustmentFields[0], adjustmentFields[1], publish] as const;
