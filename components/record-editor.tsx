"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { ProjectSummary } from "./project-summary";
import { CustomFields } from "./custom-fields";
import { customFields,customStatus,orderedStatuses,readCustomValues } from "@/lib/custom-fields";
import { ServiceSteps } from "./service-steps";
import type { AppRecord, Charge, Conversion, Entity, EventRow, FileRow, MessageRow, PaymentPurpose, PortalView, Profile, RecordDraft } from "@/lib/model";
import { allowedStates, isOperator, labelFor, numberValue, stringValue, valueArray } from "@/lib/model";
import { allowedPayments } from "@/lib/payment-rules";
import { HomeCredit } from "./home-credit";
import { OfflineReceipts } from "./offline-receipts";
import { JobCustomerHistory } from "./job-customer-history";
import { FieldWork } from "./field-work";
import { recoverableConfiguration } from "@/lib/configuration";
import { centsInput, fieldToDraft } from "@/lib/validation";
import {
  defaultValue, displayDate, displayDetail, Failure, FieldInput, Glyph, lineItems, messageOf, Money, requestJson, sendFile, Status,
} from "./ui";

type Props = {
  entity:Entity;record?:AppRecord;initial?:RecordDraft;records:AppRecord[];people:Profile[];profile:Profile;zone:string;mode:string;
  onClose:()=>void;onSave:(row:AppRecord)=>Promise<void>;onConvert:(row:AppRecord,action:Conversion)=>void;
  onOpen:(row:AppRecord)=>void;onReadback:(row:AppRecord)=>void;reload:()=>Promise<unknown>;
};
type Details = {record?:AppRecord;files:FileRow[];events:EventRow[];messages:MessageRow[];payments:Charge[];creditsUsed?:number;view?:PortalView};
type Checkout = {payment:string;amount:number;mode:"demo" | "stripe";url:string|null};

function beginning(entity:Entity,record?:AppRecord,initial?:RecordDraft) {
  const data = Object.fromEntries(entity.fields.map((field) => [field.key,record?.data[field.key] !== undefined
    ? fieldToDraft(field,record.data[field.key]) : defaultValue(field)]));
  if (entity.key === "job" && record) data.checked_steps = valueArray(record.data.checked_steps);
  return {...data,...initial?.data};
}

export function RecordEditor({entity,record,initial,records,people,profile,zone,mode,onClose,onSave,onConvert,onOpen,onReadback,reload}:Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draftBase,setDraftBase] = useState(record);
  const [tab,setTab] = useState("details");
  const [title,setTitle] = useState(record?.title ?? initial?.title ?? "");
  const [custom,setCustom]=useState(()=>readCustomValues(record?.data.custom_values));
  const [status,setStatus] = useState(record?.status ?? initial?.status ?? entity.states[0]);
  const [data,setData] = useState<Record<string,unknown>>(() => beginning(entity,record,initial));
  const [detail,setDetail] = useState<Details|null>(null);
  const [loading,setLoading] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [notice,setNotice] = useState("");
  const [uploadProgress,setUploadProgress] = useState("");
  const [share,setShare] = useState("");
  const [checkout,setCheckout] = useState<Checkout|null>(null);
  const [refund,setRefund] = useState("");
  const [priceItem,setPriceItem] = useState("");
  const [billingAction,setBillingAction] = useState<"pause"|"resume"|"cancel"|null>(null);
  const [refundAmount,setRefundAmount] = useState("");
  const refundRequest=useRef("");
  const messageRequest=useRef<string|null>(null);
  const creationRequest=useRef<string|null>(initial?.requestId??null);
  const [recoverCheckout,setRecoverCheckout]=useState("");
  const [checkoutSession,setCheckoutSession]=useState("");
  const operator = isOperator(profile);
  const paymentEditor = operator&&!!entity.payments?.length;
  const draftRecord = paymentEditor?draftBase??record:record;
  const editable = operator || profile.role === "vendor" && record?.kind === "ticket" ||
    profile.role==="technician" && record?.kind==="job";
  const refZone = records.find(({id}) => id === data.location)?.data.timezone ?? record?.data.timezone;
  const timeZone = stringValue(refZone) || zone;
  const id = record?.id;

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
    return () => {if(el?.open)el.close();};
  },[]);
  useEffect(() => {
    let current = true;
    if (id) {
      requestJson<Details>("record?id="+id).then((next) => {if(current)setDetail(next);})
        .catch((error) => {if(current)setError(messageOf(error));});
    }
    return () => {current = false;};
  },[id,record?.version]);
  async function run<T>(work:()=>Promise<T>) {
    setBusy(true);setError("");setNotice("");
    try {return await work();}
    catch(error){setError(messageOf(error));return null;}
    finally {setBusy(false);}
  }
  async function updateDetails() {
    if (id) setDetail(await requestJson<Details>("record?id="+id));
  }
  const statusLabels=customStatus(records,entity.key);
  const additional=customFields(records,entity.key,stringValue(data.location)||record?.location_id||null);
  async function save(event:FormEvent) {
    event.preventDefault();
    if(readback){setError("Refresh the record details before saving.");return;}
    const allowed = operator ? data : Object.fromEntries(Object.entries(data)
      .filter(([key])=>(profile.role==="technician"?["checked_steps","completion","notes"]:["starts_at","ends_at","resolution"]).includes(key)));
    const pendingKey="home-service:create:"+profile.id+":"+entity.key;
    if(!id){
      creationRequest.current??=crypto.randomUUID();
      try{sessionStorage.setItem(pendingKey,JSON.stringify({requestId:creationRequest.current}));}catch{}
    }
    const item = await run(() => requestJson<AppRecord>("record",{id,kind:entity.key,title,status,version:draftRecord?.version,
      requestId:id?undefined:creationRequest.current,occurrence:id?undefined:initial?.occurrence,
      data:{...allowed,...(operator&&additional.length?{custom_values:custom}:{})}}));
    if (!item) return;
    if(!id)try{sessionStorage.removeItem(pendingKey);}catch{}
    setDraftBase(item);setStatus(item.status);setTitle(item.title);setData(beginning(entity,item));setCustom(readCustomValues(item.data.custom_values));
    setNotice(item.operation_reused&&initial?.occurrence?"This visit already exists. Review its schedule.":"Saved.");
    await onSave(item);
  }
  async function start(purpose:PaymentPurpose) {
    const result = await run(() => requestJson<Checkout>("payments/start",{id,purpose}));
    if (result?.url) window.location.assign(result.url);
    else if(result)setCheckout(result);
  }
  async function complete() {
    if(!checkout) return;
    await run(async () => {
      const result = await requestJson<{result:string}>("payments/demo",{id,payment:checkout.payment});
      setCheckout(null);
      await updateDetails();
      const next = await requestJson<{records:AppRecord[]}>("workspace");
      const updated = next.records.find((row)=>row.id===id);
      if(updated)await onSave(updated);
      setNotice(["paid","duplicate","already_processed"].includes(result.result) ? "Test payment recorded." : "Test payment requires review.");
    });
  }
  async function makeShare() {
    const response = await run(() => requestJson<{url:string}>("share",{id}));
    if (response) setShare(response.url);
  }
  async function send(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement=event.currentTarget as HTMLFormElement;
    const form = new FormData(formElement);
    const due = stringValue(form.get("due"));
    await run(async () => {
      const storage="home-service:message:"+profile.id+":"+id;
      if(!messageRequest.current) {
        let pending:string|null=null;
        try{pending=sessionStorage.getItem(storage);}catch{}
        if(pending) {
          const prior=await requestJson<{message:{status:string}|null}>("message/attempt?"+new URLSearchParams({id:id!,request:pending}));
          if(prior.message){
            try{sessionStorage.removeItem(storage);}catch{}
            formElement.reset();setNotice("The previous message already exists. Review its delivery status before sending again.");
            await updateDetails();return;
          }
          messageRequest.current=pending;
        }
      }
      messageRequest.current??=crypto.randomUUID();
      try{sessionStorage.setItem(storage,messageRequest.current);}catch{}
      const result=await requestJson<{status:string}>("message",{id,channel:form.get("channel"),subject:form.get("subject"),body:form.get("body"),
        due:due ? new Date(due).toISOString() : undefined,link:form.get("link")==="on",request:messageRequest.current??=crypto.randomUUID()});
      messageRequest.current=null;try{sessionStorage.removeItem(storage);}catch{}formElement.reset();
      setNotice(result.status==="already_queued"?"This message already exists.":"Message queued.");
      try{await updateDetails();}catch{setError("The message was queued. Refresh Activity to see it.");}
    });
  }
  async function upload(files:File[]) {
    if(!files.length)return;
    await run(async ()=>{
      const remaining=Math.max(0,20-(detail?.files.length??0));
      if(files.length>remaining)throw new Error("Choose at most "+remaining+" more attachments for this record.");
      let uploaded=0;
      const failures:string[]=[];
      try {
        for(const [index,file] of files.entries()){
          setUploadProgress("Uploading "+(index+1)+" of "+files.length+"…");
          try {await sendFile(file,{id});uploaded++;}
          catch(error){failures.push(file.name+": "+messageOf(error));}
        }
        if(uploaded)await updateDetails();
        if(uploaded)setNotice(uploaded+" "+(uploaded===1?"attachment added.":"attachments added."));
        if(failures.length)setError(failures.join(" "));
      }finally {setUploadProgress("");}
    });
  }
  async function showRefund(item:Charge) {
    await run(async()=>{
      const storage="home-service:refund:"+profile.id+":"+id+":"+item.id;
      let pending:{request:string;amount:number|null}|null=null;
      try{const raw=sessionStorage.getItem(storage);if(raw)pending=JSON.parse(raw);}catch{}
      if(pending) {
        const prior=await requestJson<{attempt:{id:string;requested_amount:number|null;status:string}|null}>(
          "payments/refund-attempt?"+new URLSearchParams({id:id!,payment:item.id,request:pending.request}));
        if(prior.attempt&&["settled","failed"].includes(prior.attempt.status)){
          setRefund("");
          await updateDetails();await reload();
          try{sessionStorage.removeItem(storage);}catch{}
          setNotice(prior.attempt.status==="settled"?"The earlier refund was recorded. Review the balance before starting a new refund.":"The earlier refund failed. Start a new refund when ready.");
          return;
        }
        refundRequest.current=pending.request;
        const amount=prior.attempt?prior.attempt.requested_amount:pending.amount;
        setRefundAmount(amount==null?"":String(amount/100));
      } else {
        refundRequest.current=item.refund_request?.id??crypto.randomUUID();
        setRefundAmount(item.refund_request?.requested_amount!=null?String(item.refund_request.requested_amount/100):"");
      }
      setRefund(item.id);
    });
  }

  async function requestRefund(event:FormEvent) {
    event.preventDefault();
    await run(async () => {
      const amount = refundAmount ? Math.round(Number(refundAmount)*100) : undefined;
      const storage="home-service:refund:"+profile.id+":"+id+":"+refund;
      try{sessionStorage.setItem(storage,JSON.stringify({request:refundRequest.current,amount:amount??null}));}catch{}
      const result = await requestJson<{status:string}>("payments/refund",{id,payment:refund,request:refundRequest.current,amount});
      setRefund("");setRefundAmount("");
      setNotice(result.status==="failed"?"The provider refund failed. Review it and start a new attempt.":
        result.status==="requested"?"Refund requested. The provider event will update the balance.":"Refund recorded.");
      try{
        await updateDetails();await reload();
        if(result.status!=="requested")sessionStorage.removeItem(storage);
      }catch{setError("The refund request was recorded. Refresh the payment details before starting another refund.");}
    });
  }
  async function reconcilePayment(event:FormEvent) {
    event.preventDefault();
    await run(async()=>{
      const result=await requestJson<{status:string}>("payments/reconcile",{id,payment:recoverCheckout,session:checkoutSession||undefined});
      setRecoverCheckout("");setCheckoutSession("");await updateDetails();await reload();
      setNotice(result.status==="void"?"Checkout closed. The outstanding balance is available again.":"Provider checkout reviewed. Check the current balance and payment status.");
    });
  }
  async function manageBilling() {
    if (!billingAction) return;
    await run(async () => {
      const result = await requestJson<{status:string}>("payments/subscription",{id,command:billingAction});
      setBillingAction(null); await updateDetails();
      const next = await requestJson<{records:AppRecord[]}>("workspace");
      const latest=next.records.find((row)=>row.id===id);
      if(latest)await onSave(latest);
      setNotice("Subscription "+result.status+".");
    });
  }
  const priced = records.filter((row)=>row.kind==="price_item"&&row.status==="active");
  const billingRecord = paymentEditor ?
    [record,draftRecord,records.find(row=>row.id===id),detail?.record].reduce<AppRecord|undefined>(
      (latest,row)=>row&&(!latest||row.version>=latest.version)?row:latest,undefined) : record;
  const readback=paymentEditor&&draftRecord&&billingRecord&&billingRecord.version>draftRecord.version?billingRecord:undefined;
  const unsaved=!!readback&&!!draftRecord&&(title!==draftRecord.title||status!==draftRecord.status||
    JSON.stringify(data)!==JSON.stringify(beginning(entity,draftRecord))||JSON.stringify(custom)!==JSON.stringify(readCustomValues(draftRecord.data.custom_values)));
  function adoptReadback(row:AppRecord) {
    setDraftBase(row);
    setTitle(row.title);setStatus(row.status);setData(beginning(entity,row));setCustom(readCustomValues(row.data.custom_values));
    onReadback(row);
  }
  const subscribed = detail?.payments.some((item)=>item.period && item.provider_subscription && item.status==="paid");
  const canRestore=record?.status==="archived"&&recoverableConfiguration.has(entity.key);
  const manager=profile.role==="owner"||profile.role==="manager";
  const availableChoices = canRestore ? ["archived"] : draftRecord && profile.role !== "vendor" ? allowedStates(entity,draftRecord.status)
    : draftRecord && profile.role === "vendor" ? allowedStates(entity,draftRecord.status).filter((item)=>[draftRecord.status,"scheduled","in_progress","completed"].includes(item))
    : entity.states;
  const choices=availableChoices.filter(value=>value!=="paid"||entity.key!=="invoice"||draftRecord?.status==="paid"||
    draftRecord!==undefined&&draftRecord!==null&&draftRecord.amount_cents===0);
  const related = id ? records.filter((row)=>row.parent_id===id || row.data.asset===id || row.data.plan===id ||
    row.data.preventive===id || row.data.site===id || row.data.equipment===id || row.data.project===id ||
    record?.kind==="customer"&&row.customer_id===id).slice(0,25) : [];
  const requiredSteps = valueArray(record?.data.required_steps);
  const tabs = ["details",...(id ? ["activity"] : []),...(id && operator && entity.section==="operations" ? ["customer"] : [])];

  return <dialog className="record-dialog" ref={dialog} aria-labelledby="record-heading" onCancel={(event)=>{event.preventDefault();onClose();}}>
    <div className="drawer-header">
      <div><p className="eyebrow">{entity.label}{record?.data.document_number ? " · "+String(record.data.document_number):""}</p><h2 id="record-heading">{record?.title ?? "New "+entity.label.toLowerCase()}</h2></div>
      {billingRecord ? <Status value={billingRecord.status} label={statusLabels.get(billingRecord.status)?.label} tone={statusLabels.get(billingRecord.status)?.tone}/>:null}
      <button className="button icon subtle" type="button" aria-label="Close record" onClick={onClose}><Glyph name="close"/></button>
    </div>
    <div className="drawer-tabs tab-list">
      {tabs.map((option)=><button key={option} type="button" aria-pressed={tab===option} className={tab===option?"selected":""}
        onClick={()=>{if(option==="details"&&readback&&!unsaved)adoptReadback(readback);setTab(option);setError("");}}>{option==="customer"?"Customer tools":labelFor(option)}</button>)}
    </div>
    <div className="drawer-content">
      {error ? <Failure>{error}</Failure>:null}
      {error&&!id?<button type="button" className="button subtle" onClick={()=>{
        creationRequest.current=crypto.randomUUID();try{sessionStorage.removeItem("home-service:create:"+profile.id+":"+entity.key);}catch{}
        setError("");setNotice("Saving now will create a separate record. Continue after reviewing the earlier attempt.");
      }}>Start separate creation</button>:null}
      {notice ? <p className="notice" role="status">{notice}</p>:null}
      {tab==="details" ? <>
        {readback&&editable?<section className="notice">
          <p>This record changed. Refresh the details before saving.{unsaved?" Refreshing discards your unsaved edits.":""}</p>
          <button type="button" className="button subtle" disabled={busy} onClick={()=>adoptReadback(readback)}>{unsaved?"Discard edits and refresh":"Refresh details"}</button>
        </section>:null}
        {record&&canRestore&&manager?<section className="notice">
          <p>Restore the previous configuration status. A restored public service can be published after review.</p>
          <button type="button" className="button subtle" disabled={busy} onClick={async()=>{
            const saved=await run(()=>requestJson<AppRecord>("configuration/restore",{id:record.id,version:record.version}));
            if(saved){setStatus(saved.status);setData(beginning(entity,saved));setNotice("Configuration restored.");await onSave(saved);}
          }}>Restore configuration</button>
        </section>:null}
        {editable ? <form id="record-form" onSubmit={save}>
          {requiredSteps.length ? <ServiceSteps steps={requiredSteps} checked={valueArray(data.checked_steps)}
            readOnly={busy || record?.status === "archived"}
            onChange={(checked) => setData((previous) => ({...previous,checked_steps:checked}))}/> : null}
          <div className="form-grid">
            <label className="field"><span>Name</span><input required value={title} maxLength={180} readOnly={!operator}
              onChange={(event)=>setTitle(event.target.value)}/></label>
            <label className="field"><span>Status</span><select aria-label="Status" value={status} onChange={(event)=>setStatus(event.target.value)}>
              {orderedStatuses(choices,statusLabels).map((item)=><option value={item} key={item}>{statusLabels.get(item)?.label||labelFor(item)}</option>)}</select></label>
            {entity.fields.filter((field)=>operator || (profile.role==="technician" ? ["completion","notes"] : ["starts_at","ends_at","resolution"]).includes(field.key)).map((field)=><FieldInput key={field.key}
              field={field} timezone={timeZone} value={data[field.key]} records={records} people={people}
              change={(value)=>setData((before)=>({...before,[field.key]:value,...(entity.key==="customer"&&field.key==="phone"?{sms_consent:false}:{})}))}/>)}
            {operator && priced.length && entity.fields.some((field)=>field.key==="line_items") ? <div className="field wide">
              <label htmlFor="price-book-select">Use the price book</label>
              <div className="actions"><select id="price-book-select" value={priceItem} onChange={(event)=>setPriceItem(event.target.value)}>
                <option value="">Choose a price item</option>{priced.map((row)=><option value={row.id} key={row.id}>
                  {row.title} · {Money(row.amount_cents)}</option>)}</select>
                <button type="button" className="button subtle" disabled={!priceItem}
                  onClick={()=>{const item=priced.find((row)=>row.id===priceItem);if(!item)return;
                    setData((previous)=>({...previous,line_items:[...(Array.isArray(previous.line_items)?previous.line_items:[]),
                      {description:item.title,quantity:1,price:centsInput(item.amount_cents)}]}));setPriceItem("");}}>
                  Add from price book</button></div></div>:null}
          </div>
          {operator && additional.length?<CustomFields fields={additional} values={custom} change={(key,value)=>setCustom(old=>({...old,[key]:value}))}/>:null}
          {entity.fields.some((field)=>field.type==="datetime") ? <p className="muted">Times in {timeZone.replaceAll("_"," ")}.</p>:null}
        </form>: null}
        {!operator && record ? <dl className="read-grid">
          {entity.fields.filter((field)=>record.data[field.key] != null && field.type!=="lines").map((field)=><div key={field.key}>
            <dt>{field.label}</dt><dd>{displayDetail(field,detail?.view?.data[field.key] ?? record.data[field.key],timeZone)}</dd>
          </div>)}</dl>:null}
        {record?.kind==="pass" && detail?.creditsUsed!==undefined ?
          <p className="notice">{detail.creditsUsed} class credits used{record.data.unlimited ? " · Unlimited pass" :
            " · "+Math.max(0,numberValue(record.data.credits)-detail.creditsUsed)+" remaining"}.</p>:null}
        {record?.kind==="job"&&operator&&record.customer_id&&record.data.address&&!record.data.site?
          <button type="button" className="button subtle" disabled={busy} onClick={async()=>{
            const saved=await run(()=>requestJson<AppRecord>("jobs/site",{id:record.id,version:record.version}));
            if(saved){setData(beginning(entity,saved));await onSave(saved);}
          }}>Save address as a customer site</button>:null}
        {record?.kind==="project"&&operator?<ProjectSummary project={record} records={records} zone={timeZone} onOpen={onOpen}/>:null}
        {record && entity.document && operator ? <Link className="button subtle" href={"/workspace/print?id="+id} target="_blank">
          <Glyph name="document" size={16}/> Open {entity.document.toLowerCase()}</Link>:null}
        {record && operator && entity.conversion?.some((item)=>item.when.includes(record.status)) ?
          <div className="actions panel-gap">{entity.conversion.filter((item)=>item.when.includes(record.status))
            .map((item)=><button className="button subtle" type="button" key={item.label} onClick={()=>onConvert(record,item)}>
              {item.label}<Glyph name="right" size={16}/></button>)}</div>:null}
        {record?.kind==="job" && editable ? <FieldWork job={record} people={people} profile={profile} zone={timeZone} reload={reload}/>:null}
        {editable && record?.kind==="job" ? <JobCustomerHistory record={record} field={!operator} zone={timeZone} onOpen={onOpen}/>:null}
        {related.length > 0 ? <section className="panel-gap"><h3>Linked work</h3><div className="feed-list linked">
          {related.map((row)=><button className="feed-item" key={row.id} onClick={()=>onOpen(row)}>
            <span><strong>{row.title}</strong><small>{labelFor(row.kind)}</small></span><Status value={row.status}/></button>)}
        </div></section>:null}
      </>:null}
      {tab==="activity" && id ? <>
        {operator && detail?.messages.some(job=>job.document_snapshot)?<section className="panel-gap pad-divider">
          <h3>Sent document history</h3>
          {detail.messages.filter(job=>job.document_snapshot).map(job=><details key={job.id}>
            <summary>{job.subject} · {labelFor(job.status)} · {job.attempts} attempts</summary>
            <p>{job.body}</p>{job.document_cc?<p>CC {job.document_cc}</p>:null}
            <Link className="button subtle small" href={"/workspace/print?id="+id+"&message="+job.id} target="_blank">Open original document</Link>
            <ul>{job.delivery_history?.map(attempt=><li key={attempt.attempt}>
              Attempt {attempt.attempt} · {labelFor(attempt.status)}{attempt.error?" · "+attempt.error:""}</li>)}</ul>
          </details>)}
        </section>:null}

        <section>
          <div className="section-heading"><div><h3>Activity</h3><p>Recent updates to this item.</p></div></div>
          {detail?.events.length ? <ol className="timeline">{detail.events.map((event)=><li key={event.id}>
            <span className="timeline-mark"/><div><strong>{labelFor(event.type)}</strong>
              <small>{displayDate(event.created_at,zone)}{typeof event.detail.to === "string" ? " · "+labelFor(event.detail.to) : ""}</small>
              {typeof event.detail.message === "string" ? <p>{event.detail.message}</p>:null}
            </div>
          </li>)}</ol>:<p className="muted">{detail?"No activity yet.":"Loading activity…"}</p>}
        </section>
        {profile.role!=="customer" ? <section className="pad-divider">
          <h3>Attachments</h3>
          {detail?.files.length ? <div className="attachment-list">{detail.files.map((file)=><a className="button subtle small" href={"/api/file?id="+file.id}
            key={file.id}><Glyph name="download" size={16}/>{file.filename}</a>)}</div>:<p className="muted">No attachments yet.</p>}
          {editable && (profile.role!=="technician" || ["scheduled","in_progress"].includes(record.status)) ? <label className="field"><span>Attach photos or PDFs</span><input type="file" disabled={busy||!detail} multiple
            accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(event)=>{
              const files=Array.from(event.currentTarget.files??[]);
              event.currentTarget.value="";
              void upload(files);
            }}/>
            <small>Up to 4 MB per file and 20 attachments per record.</small></label>:null}
          {uploadProgress?<p aria-live="polite" className="muted">{uploadProgress}</p>:null}
        </section>:null}
      </>:null}
      {tab==="customer" && record && billingRecord && operator ? <>
        {billingRecord.kind==="invoice" && billingRecord.customer_id && ["owner","manager"].includes(profile.role)?
          <HomeCredit record={billingRecord} actor={profile.id} onSave={onSave}/>:null}
        <section><h3>Customer link</h3><p>Share a link to this item, its status, and any available approvals or payments.</p>
          <div className="actions"><button className="button primary" disabled={busy} onClick={makeShare}><Glyph name="right" size={16}/> Create customer link</button>
            {share ? <Link className="button subtle" href={share} target="_blank">Open customer link</Link>:null}</div>
          {share ? <input aria-label="Customer link" className="share-url" readOnly value={share}/>:null}
        </section>
        {["owner","manager"].includes(profile.role) && ["invoice","sale","pass","reservation"].includes(billingRecord.kind) &&
          ((billingRecord.kind !== "pass" || billingRecord.data.period === "once") || detail?.payments.some(payment => payment.tender && payment.tender !== "stripe"))
          ? <OfflineReceipts record={billingRecord} payments={detail?.payments ?? []} zone={timeZone}
              canCollect={allowedPayments(entity,billingRecord).length > 0 && (billingRecord.kind !== "pass" || billingRecord.data.period === "once")}
              onSaved={async updated => { await updateDetails(); await onSave(updated); }}/> : null}
        {entity.payments?.length ? <section className="pad-divider">
          <h3>Payments</h3>
          <div className="totals"><div><span>Total</span><strong>{Money(billingRecord.amount_cents)}</strong></div>
            <div><span>Paid</span><strong>{Money(numberValue(billingRecord.data.paid_cents))}</strong></div></div>
          {lineItems(billingRecord.data.line_items).length ? <p className="muted">See the document for its itemized subtotal.</p>:null}
          {!checkout ? <div className="actions">
            {allowedPayments(entity,billingRecord).map((rule)=><button className="button subtle" key={rule.purpose}
              disabled={busy||mode==="disabled"} onClick={()=>start(rule.purpose)}>{rule.label} · {Money(rule.amount)}</button>)}
          </div>:<div className="notice"><p>Local test checkout · {Money(checkout.amount)}</p>
            <button className="button primary" disabled={busy} onClick={complete}>Complete test payment</button></div>}
          {detail?.payments.length ? <ul className="payment-list">{detail.payments.map((item)=><li key={item.id}>
            <span>{labelFor(item.purpose)} · {Money(item.amount)}{item.refunded ? " · refunded "+Money(item.refunded):""}</span>
            <Status value={item.status}/>
            {item.reconciliation_note?<small>{item.reconciliation_note}</small>:null}
            {manager && ["open","issue"].includes(item.status) && (item.tender??"stripe")==="stripe" ?
              <button className="button small subtle" type="button" onClick={()=>{setRecoverCheckout(item.id);setCheckoutSession("");}}>Reconcile checkout</button>:null}
            {manager && (item.refund_request || ["paid","issue"].includes(item.status) && (item.tender??"stripe")==="stripe" &&
              item.provider_intent && item.refunded<item.amount && (!item.reconciliation_note||item.reconciliation_note==="Payment received after checkout closed.")) ?
              <button className="button small subtle" disabled={busy} onClick={()=>void showRefund(item)}>{item.refund_request?"Resume refund":"Refund"}</button>:null}
          </li>)}</ul>:null}
          {subscribed && billingRecord.kind==="pass" && billingRecord.status!=="ended" && ["owner","manager"].includes(profile.role) ? <div className="actions">
            {billingRecord.status==="active" ? <button type="button" className="button subtle" disabled={busy} onClick={()=>setBillingAction("pause")}>Pause billing</button>:null}
            {billingRecord.status==="paused" ? <button type="button" className="button subtle" disabled={busy} onClick={()=>setBillingAction("resume")}>Resume billing</button>:null}
            <button type="button" className="button subtle" disabled={busy} onClick={()=>setBillingAction("cancel")}>End subscription</button>
          </div>:null}
          {billingAction ? <div className="notice panel-gap">
            <p>Confirm {billingAction==="cancel"?"ending this subscription":billingAction+" billing"}.</p>
            <div className="actions"><button type="button" className="button primary" disabled={busy} onClick={manageBilling}>Confirm billing change</button>
              <button type="button" className="button subtle" onClick={()=>setBillingAction(null)}>Back</button></div>
          </div>:null}
          {recoverCheckout?<form onSubmit={reconcilePayment} className="panel pad nested-form">
            <p>Check the provider status. An unpaid checkout can be expired. A payment under review can be closed after a verified full provider refund.</p>
            <label className="field"><span>Stripe checkout session ID (if needed)</span><input value={checkoutSession} onChange={event=>setCheckoutSession(event.target.value)}/></label>
            <div className="actions"><button className="button primary" disabled={busy}>Verify and reconcile</button>
              <button type="button" className="button subtle" onClick={()=>setRecoverCheckout("")}>Back</button></div>
          </form>:null}
          {refund ? <form onSubmit={requestRefund} className="panel pad nested-form">
            <label className="field"><span>Refund amount (blank for remaining)</span><input type="number" min="0.01" step="0.01"
              value={refundAmount} readOnly={!!detail?.payments.find(item=>item.id===refund)?.refund_request} onChange={(event)=>setRefundAmount(event.target.value)}/></label>
            <div className="actions"><button className="button primary" disabled={busy}>Confirm refund</button>
              <button className="button subtle" type="button" onClick={()=>setRefund("")}>Back</button></div>
          </form>:null}
        </section>:null}
        <section className="pad-divider">
          <h3>Send a reminder or update</h3>
          <form onSubmit={send}>
            <div className="form-grid">
              <label className="field"><span>Channel</span><select name="channel"><option value="email">Email</option><option value="sms">SMS</option></select></label>
              <label className="field"><span>Send at (optional)</span><input type="datetime-local" name="due"/></label>
              <label className="field wide"><span>Subject</span><input name="subject" defaultValue={"Update on "+record.title} required maxLength={150}/></label>
              <label className="field wide"><span>Message</span><textarea name="body" required rows={3} maxLength={3200}/>
                <small>SMS is limited to 1,600 characters including the customer link and opt-out text.</small></label>
              <label className="toggle-line wide"><input name="link" type="checkbox" defaultChecked/><span>Include customer link</span></label>
            </div>
            <div className="actions"><button className="button primary" disabled={busy||!record.customer_id} type="submit">Queue message</button>
              {mode==="demo"?<button type="button" className="button subtle" disabled={busy} onClick={()=>{
                void run(async()=>{setLoading(true);try{await requestJson("outbox/run",{});await updateDetails();setNotice("Local queue processed.");}
                finally{setLoading(false);}});
              }}>{loading?"Processing…":"Process local queue"}</button>:null}
            </div>
          </form>
          {detail?.messages.length ? <ul className="payment-list">{detail.messages.map((item)=><li key={item.id}>
            <span><strong>{item.subject}</strong><small>{labelFor(item.channel)} · {item.recipient}</small>{item.last_error ? <small>{item.last_error}</small>:null}</span>
            <Status value={item.status}/>
            {manager&&[item.portal_expires_at,item.document_expires_at].some(expiry=>expiry&&Date.parse(expiry)>Date.now())?
              <button className="button subtle small" type="button" onClick={()=>void run(async()=>{
                if(!window.confirm("Expire the customer links in this message? You can issue new links after verifying the recipient."))return;
                await requestJson("documents/revoke",{id,message:item.id});await updateDetails();setNotice("Customer links expired.");
              })}>Revoke links</button>:null}</li>)}</ul>:null}
        </section>
      </>:null}
    </div>
    <footer className="drawer-footer">
      <button className="button subtle" onClick={onClose}>Close</button>
      {tab==="details" && editable ? <button className="button primary" form="record-form" type="submit" disabled={busy||!!readback}>
        {busy?"Saving…":record?"Save changes":"Create "+entity.label.toLowerCase()}
      </button>:null}
    </footer>
  </dialog>;
}
