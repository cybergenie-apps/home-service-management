"use client";

import type { Field, AppRecord, Profile, LineItem } from "@/lib/model";
import { centsInput, localInput } from "@/lib/validation";
import { labelFor, numberValue, valueArray } from "@/lib/model";
import {
  Activity, Archive, ArrowDownToLine, ArrowLeft, ArrowRight, Bell, CalendarDays, Check, ChevronDown, ChevronRight,
  Clock3, ClipboardList, CreditCard, FileText, Grid2X2, Inbox, LayoutDashboard, MapPin, Menu, Package, Plus, Repeat2,
  Search, Settings, Ticket, Users, Wallet, Wrench, X,
} from "lucide-react";

const icons = {
  activity:Activity,archive:Archive,download:ArrowDownToLine,left:ArrowLeft,right:ArrowRight,bell:Bell,
  calendar:CalendarDays,check:Check,down:ChevronDown,chevron:ChevronRight,clock:Clock3,list:ClipboardList,
  card:CreditCard,document:FileText,grid:Grid2X2,inbox:Inbox,overview:LayoutDashboard,location:MapPin,
  menu:Menu,asset:Package,plus:Plus,repeat:Repeat2,search:Search,settings:Settings,ticket:Ticket,people:Users,
  wallet:Wallet,tools:Wrench,close:X,
};
export function Glyph({name,size = 18}:{name:string;size?:number}) {
  const Symbol = icons[name as keyof typeof icons] ?? FileText;
  return <Symbol size={size} strokeWidth={1.75} aria-hidden="true"/>;
}

export function Money(amount:number) {
  return new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(amount/100);
}

export function displayDate(date:string|null|undefined,zone?:string,includeTime = true) {
  if (!date) return "—";
  const calendarDay=/^\d{4}-\d{2}-\d{2}$/.test(date);
  const normalized = calendarDay ? date+"T12:00:00Z" : date;
  const value = Date.parse(normalized);
  if (!Number.isFinite(value)) return date;
  const options:Intl.DateTimeFormatOptions = {month:"short",day:"numeric",timeZone:calendarDay?"UTC":zone??"UTC"};
  if(calendarDay)options.year="numeric";
  if (includeTime && normalized === date) Object.assign(options,{hour:"numeric",minute:"2-digit"});
  return new Intl.DateTimeFormat("en-US",options).format(value);
}

const calm = new Set(["active","accepted","completed","confirmed","paid","closed","done","checked_in","reserved","approved","complete"]);
const warm = new Set(["pending","held","awaiting_approval","overdue","payment_due","waitlisted","proposed","sent","triaged","open","paused","retry"]);
const alert = new Set(["expired","declined","cancelled","void","needs_review","failed","issue","out_of_service"]);
export function Status({value,label,tone}:{value:string;label?:string;tone?:"neutral"|"calm"|"warm"|"alert"}) {
  const color = tone ?? (calm.has(value) ? "calm" : warm.has(value) ? "warm" : alert.has(value) ? "alert" : "neutral");
  return <span className={"status "+color}><span aria-hidden="true"/>{label||labelFor(value)}</span>;
}

export class ApiError extends Error {
  constructor(message:string, readonly status:number,readonly code?:string) { super(message); }
}
export async function requestJson<T>(path:string, body?:unknown):Promise<T> {
  const result = await fetch("/api/"+path,body === undefined ? {cache:"no-store"} : {
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),
  });
  const response = await result.json().catch(() => ({})) as {error?:string;code?:string};
  if (!result.ok) throw new ApiError(response.error ?? "The request could not be completed.",result.status,response.code);
  return response as T;
}

export function messageOf(error:unknown) {
  return error instanceof Error ? error.message : "The request could not be completed.";
}

export async function sendFile(file:File,scope:{id?:string;token?:string}) {
  const body = new FormData();
  body.set("file",file);
  if (scope.id) body.set("id",scope.id);
  if (scope.token) body.set("token",scope.token);
  const result = await fetch("/api/file",{method:"POST",body});
  if (!result.ok) {
    const response = await result.json().catch(() => ({})) as {error?:string};
    throw new Error(response.error ?? "The file could not be uploaded.");
  }
}

export type Choice = {id:string;title:string};
type FieldProps = {
  field:Field;
  value:unknown;
  change:(value:unknown)=>void;
  records?:AppRecord[];
  people?:Profile[];
  choices?:Choice[];
  timezone:string;
  prefix?:string;
};

type EditableLine = {description:string;quantity:number|string;price:string|number};

function LineItems({id,value,change}:{id:string;value:unknown;change:(value:unknown)=>void}) {
  const rows = Array.isArray(value) ? value as EditableLine[] : [];
  const update = (index:number,patch:Partial<EditableLine>) => change(rows.map((row,i) => i === index ? {...row,...patch}:row));
  return <div className="line-editor" id={id}>
    {rows.length ? <div className="line-head"><span>Description</span><span>Qty.</span><span>Unit price</span><span/></div> : null}
    {rows.map((row,index) => <div className="line-row" key={index}>
      <input aria-label={"Line "+(index+1)+" description"} value={row.description} onChange={(event) => update(index,{description:event.target.value})} required/>
      <input aria-label={"Line "+(index+1)+" quantity"} type="number" min="1" value={row.quantity} onChange={(event) => update(index,{quantity:event.target.value})} required/>
      <input aria-label={"Line "+(index+1)+" unit price"} type="number" min="0" step="0.01" value={row.price} onChange={(event) => update(index,{price:event.target.value})} required/>
      <button type="button" className="button icon quiet" aria-label={"Remove line "+(index+1)} onClick={() => change(rows.filter((_,i) => i !== index))}><Glyph name="close" size={16}/></button>
    </div>)}
    <button type="button" className="button subtle small" disabled={rows.length>=40} onClick={() => change([...rows,{description:"",quantity:1,price:"0.00"}])}>
      <Glyph name="plus" size={16}/> Add line
    </button>
  </div>;
}

export function FieldInput({field,value,change,records,people,choices,timezone,prefix="field"}:FieldProps) {
  const id = prefix + "-" + field.key;
  const input = (typeof value === "string" || typeof value === "number") ? String(value) : "";
  const options = choices ?? (field.type === "person" ? (people ?? []).map((person) => ({id:person.id,title:person.name}))
    : (records ?? []).filter(row=>row.kind===field.target&&(!["archived","inactive"].includes(row.status)||
      field.key==="technicians"&&valueArray(value).includes(row.id)))
      .map(row=>({id:row.id,title:row.title+(["archived","inactive"].includes(row.status)?" (unavailable)":"")})));
  if (field.type === "toggle") return <label className="toggle-line" htmlFor={id}>
    <input id={id} type="checkbox" checked={value === true} onChange={(event) => change(event.target.checked)}/>
    <span>{field.label}{field.hint ? <small>{field.hint}</small> : null}</span>
  </label>;

  if (field.type === "references") {
    const selected = Array.isArray(value) ? value as string[] : [];
    return <fieldset className="field choices">
      <legend>{field.label}</legend>
      {options.length === 0 ? <small>No options yet.</small> : <div className="option-list">
        {options.map((item) => <label key={item.id} className="toggle-line">
          <input type="checkbox" checked={selected.includes(item.id)} onChange={(event) => change(event.target.checked
            ? [...selected,item.id] : selected.filter((id) => id !== item.id))}/><span>{item.title}</span>
        </label>)}
      </div>}
      {field.hint ? <small>{field.hint}</small> : null}
    </fieldset>;
  }

  if (field.type === "lines") return <div className="field wide">
    <span className="field-label">{field.label}</span><LineItems id={id} value={value} change={change}/>
  </div>;

  const valueForDisplay = field.type === "datetime" && (/Z$|[+-]\d\d:\d\d$/.test(input)) ? localInput(input,timezone) : input;
  const types = {"integer":"number","money":"number","percent":"number","datetime":"datetime-local","phone":"tel",
    "email":"email","date":"date"} as const;
  const type = types[field.type as keyof typeof types] ?? "text";
  return <label htmlFor={id} className={"field"+(field.type === "textarea" ? " wide" : "")}>
    <span>{field.label}{field.required ? <span className="required" aria-hidden="true"> *</span> : null}</span>
    {field.type === "textarea" ? <textarea id={id} aria-label={field.label} rows={3} value={input} required={field.required} maxLength={6000}
      onChange={(event) => change(event.target.value)}/>
    : ["select","reference","person"].includes(field.type) ? <select id={id} aria-label={field.label} required={field.required} value={input}
      onChange={(event) => change(event.target.value)}>
      <option value="">Choose an option</option>
      {(field.type === "select" ? (field.choices ?? []).map((item) => ({id:item,title:item})) : options).map((item) =>
        <option key={item.id} value={item.id}>{item.title}</option>)}
      {input && field.type !== "select" && !options.some((item) => item.id === input) ? <option value={input}>Previously selected</option>:null}
    </select>
    : <div className={field.type === "money" ? "currency-field" : undefined}>
      {field.type === "money" ? <span aria-hidden="true">$</span>:null}
      <input id={id} aria-label={field.label} type={type} value={valueForDisplay} required={field.required}
        min={field.min} max={field.max} maxLength={field.type === "text" ? 300 : undefined}
        step={field.type === "integer" ? 1 : field.type === "money" || field.type === "percent" ? 0.01 : undefined}
        onChange={(event) => change(event.target.value)}/>
    </div>}
    {field.hint ? <small>{field.hint}</small> : null}
  </label>;
}

export function displayDetail(field:Field,value:unknown,zone?:string) {
  if (value == null || value === "" || Array.isArray(value) && value.length === 0) return "—";
  if (field.type === "money") return Money(numberValue(value));
  if (field.type === "date" || field.type === "datetime") return displayDate(String(value),zone,field.type === "datetime");
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.join(", ");
  return String(value);
}

export function lineItems(value:unknown):LineItem[] {
  return Array.isArray(value) ? value.filter((item) => item && typeof item === "object") as LineItem[] : [];
}

export function defaultValue(field:Field) {
  if (field.type === "references" || field.type === "lines") return [];
  if (field.type === "money") return centsInput(numberValue(field.default));
  return field.default ?? "";
}

export function Failure({children}:{children:string}) {
  return <p role="alert" className="notice error">{children}</p>;
}
