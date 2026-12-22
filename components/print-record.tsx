"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { definition } from "@/lib/definition";
import type { AppDefinition, AppRecord, Profile } from "@/lib/model";
import { isOperator, stringValue, valueArray } from "@/lib/model";
import { displayDate, displayDetail, Failure, Glyph, lineItems, messageOf, Money, requestJson, Status } from "./ui";

const app:AppDefinition = definition;

export function PrintRecord({id,message,issuedRows}:{id:string;message?:string;issuedRows?:AppRecord[]}) {
  const [rows,setRows] = useState<AppRecord[]>(issuedRows??[]);
  const [error,setError] = useState("");
  useEffect(() => {
    if(issuedRows)return;
    let current = true;
    const route=message?"documents/snapshot?"+new URLSearchParams({id,message}):"workspace";
    requestJson<{records:AppRecord[];profile?:Profile}>(route).then(({records,profile}) => {
      if (!message && (!profile||!isOperator(profile))) throw new Error("Sign in as staff to view this document.");
      if (!records.some((row)=>row.id===id)) throw new Error("The document could not be found.");
      if(current)setRows(records);
    }).catch((error)=>{if(current)setError(messageOf(error));});
    return ()=>{current=false;};
  },[id,message,issuedRows]);
  const record = rows.find((row)=>row.id===id);
  const entity = app.entities.find(({key})=>key===record?.kind);
  const items = lineItems(record?.data.line_items);
  const steps = record?.kind === "job" ? valueArray(record.data.required_steps) : [];
  const checked = new Set(valueArray(record?.data.checked_steps));
  const related = rows.filter((row)=>row.parent_id===id);
  const zone = stringValue(record?.data.timezone) || "America/Los_Angeles";
  const customer = rows.find((row)=>row.id===record?.customer_id);
  return <main className="print-frame">
    <header className="print-controls actions">{issuedRows?null:<Link href="/workspace" className="button subtle"><Glyph name="left"/> Workspace</Link>}
      {record ? <button className="button primary" onClick={()=>window.print()}>Print or save PDF</button>:null}</header>
    {error ? <Failure>{error}</Failure>:!record ? <p>Loading document…</p>:<article className="print-paper">
      {message?<p className="muted">Document as queued for delivery</p>:issuedRows?<p className="muted">Document as issued</p>:null}
      {typeof record.data.document_logo==="string"?<Image src={record.data.document_logo} width={120} height={48}
        alt={stringValue(record.data.document_sender)||"Business logo"} unoptimized className="document-logo"/>:null}
      <p className="eyebrow">{stringValue(record.data.document_sender)||app.title} · {entity?.document ?? entity?.label}</p>
      <div className="section-heading"><h1>{record.data.document_number ? String(record.data.document_number)+" · ":""}{record.title}</h1><Status value={record.status}/></div>
      {customer ? <p>Prepared for {stringValue(record.data.signed_customer_name)||customer.title}{!record.data.signed_customer_name&&customer.data.company ? " · "+stringValue(customer.data.company):""}</p>:null}
      {record.starts_at ? <p>{displayDate(record.starts_at,zone)}{record.ends_at ? " – "+displayDate(record.ends_at,zone):""} · {zone}</p>:null}
      <dl className="read-grid">
        {entity?.fields.filter((field)=>field.type!=="lines" && !["starts_at","ends_at"].includes(field.key) &&
          record.data[field.key]!=null && record.data[field.key]!=="" && record.data[field.key]!==false).map((field)=>{
          const raw=record.data[field.key];
          const value=record.kind==="estimate"&&field.key==="service"&&record.data.signed_service_label?record.data.signed_service_label:
            field.type==="reference" ? rows.find((row)=>row.id===raw)?.title :
            field.type==="references" && Array.isArray(raw) ? raw.map((id)=>rows.find((row)=>row.id===id)?.title).filter(Boolean) : raw;
          if(Array.isArray(value)&&!value.length)return null;
          return <div key={field.key} className={field.type==="textarea"?"wide":""}>
            <dt>{field.label}</dt><dd>{displayDetail(field,value,zone)}</dd></div>;
        })}
      </dl>
      {steps.length ? <section>
        <h2>Required service steps</h2>
        <ul>{steps.map((step,index) => <li key={step}>{checked.has(String(index)) ? "Complete" : "Open"} · {step}</li>)}</ul>
      </section> : null}
      {items.length ? <table><thead><tr><th>Description</th><th>Quantity</th><th>Unit price</th><th>Total</th></tr></thead>
        <tbody>{items.map((line,index)=><tr key={index}><td>{line.description}</td><td>{line.quantity}</td>
          <td>{Money(line.unit_cents)}</td><td>{Money(line.unit_cents*line.quantity)}</td></tr>)}</tbody></table>:null}
      {record.amount_cents ? <p className="print-total">Total <strong>{Money(record.amount_cents)}</strong></p>:null}
      {record.data.signed_name ? <p className="notice">Accepted by {stringValue(record.data.signed_name)} · {displayDate(stringValue(record.data.signed_at),zone)}</p>:
        record.data.office_accepted_at?<p className="notice">Office-recorded acceptance · {displayDate(stringValue(record.data.office_accepted_at),zone)}</p>:null}
      {related.length ? <><h2>{entity?.document==="Manifest" ? "Guest manifest" : entity?.document==="Roster" ? "Attendance roster" : "Linked work"}</h2>
        <table><thead><tr><th>Item</th><th>Customer or assignee</th><th>Status</th>
          {entity?.document==="Manifest"?<><th>Guests</th><th>Waiver</th></>:null}</tr></thead>
          <tbody>{related.map((row)=><tr key={row.id}><td>{row.title}</td><td>{rows.find((item)=>item.id===row.customer_id)?.title ?? "—"}</td><td>{row.status}</td>
            {entity?.document==="Manifest"?<><td>{String(row.data.quantity ?? 1)}</td><td>{row.data.waiver_signed?"Signed":row.data.waiver_required?"Required":"Optional"}</td></>:null}
          </tr>)}</tbody></table></>:null}
      {record.data.document_terms?<p className="pad-divider"><strong>Payment terms</strong><br/>{String(record.data.document_terms)}</p>:null}
      {record.data.document_footer?<p className="muted pad-divider">{String(record.data.document_footer)}</p>:null}
    </article>}
  </main>;
}
