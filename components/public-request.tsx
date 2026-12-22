"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { definition } from "@/lib/definition";
import type { AppDefinition, PublicOffer } from "@/lib/model";
import { stringValue } from "@/lib/model";
import { ApiError, defaultValue, displayDate, Failure, FieldInput, Glyph, messageOf, Money, requestJson, sendFile } from "./ui";

const app:AppDefinition = definition;
type CatalogResponse = {
  catalog:Record<string,PublicOffer[]>;
  options:{id:string;kind:string;activity:string;title:string;amount:number}[];
};

export function PublicRequest({initialMode,pass,defaultZone,privacyUrl}:{initialMode?:string;pass?:string;defaultZone:string;privacyUrl?:string|null}) {
  const router = useRouter();
  const mode=app.intake.find(item=>item.key===initialMode)??app.intake[0];
  const [catalog,setCatalog] = useState<CatalogResponse|null>(null);
  const [catalogError,setCatalogError]=useState("");
  const [catalogAttempt,setCatalogAttempt]=useState(0);
  const [offer,setOffer] = useState("");
  const [name,setName] = useState("");
  const [email,setEmail] = useState("");
  const [phone,setPhone] = useState("");
  const [consent,setConsent] = useState(false);
  const [waitlist,setWaitlist] = useState(true);
  const [data,setData] = useState<Record<string,unknown>>({});
  const [file,setFile] = useState<File|null>(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [savedLink,setSavedLink] = useState("");
  const [conflict,setConflict]=useState(false);
  const requestId = useRef<string|null>(null);
  useEffect(() => {
    let current = true;
    requestJson<CatalogResponse>("public").then((value) => {if (current) setCatalog(value);})
      .catch((error) => {if (current) setCatalogError(messageOf(error));});
    return () => {current = false;};
  },[catalogAttempt]);

  const entity = app.entities.find((item) => item.key === mode.kind)!;
  const offers = catalog?.catalog[mode.key] ?? [];
  const selected = offers.find((item) => item.id === offer);
  const timezone = stringValue(selected?.detail.timezone) || defaultZone;
  const fields = entity.fields.filter(field=>mode.fields.includes(field.key)).map(field=>({...field,
    required:field.required||mode.kind==="request"&&(field.key==="address"||mode.key==="request"&&field.key==="notes")}));
  function newAttempt() {
    requestId.current=null;
    try{sessionStorage.removeItem("home-service:intake-attempt");}catch{}
    setConflict(false);
  }
  const optionChoices = (kind:string) => (catalog?.options ?? []).filter((item) => item.kind === kind && item.activity === selected?.detail.activity)
    .map((item) => ({id:item.id,title:item.title+" · "+Money(item.amount)}));

  async function submit(event:FormEvent) {
    event.preventDefault();
    setError("");setBusy(true);
    try{
      requestId.current??=sessionStorage.getItem("home-service:intake-attempt")??crypto.randomUUID();
      sessionStorage.setItem("home-service:intake-attempt",requestId.current);
    }catch{requestId.current??=crypto.randomUUID();}
    const withDefaults = Object.fromEntries(fields.map((field) => [field.key,data[field.key] ?? defaultValue(field)]));
    try {
      const result = await requestJson<{portal:string}>("intake",{
        requestId:requestId.current,mode:mode.key,offer:mode.catalog?offer||undefined:undefined,name,email,phone,smsConsent:consent,
        data:withDefaults,waitlist,passToken:mode.pass ? pass : undefined,
      });
      setSavedLink(result.portal);newAttempt();
      if (file) {
        try { await sendFile(file,{token:result.portal.split("/").at(-1)}); }
        catch {
          setSavedLink(result.portal);setError("Your request was saved. Open it to try attaching the photo again.");
          return;
        }
      }
      router.push(result.portal);
    } catch(error) {
      setError(messageOf(error));
      if(error instanceof ApiError&&(error.code==="STALE"||error.code==="NOT_FOUND"))setConflict(true);
    }
    finally { setBusy(false); }
  }

  return <main className="public-frame public-flow">
    <div className="flow-intro">
      <Link className="back-link" href="/"><Glyph name="left" size={15}/> {app.title}</Link>
      <h1>{mode.label}</h1>
      <p>{mode.description}</p>
      {app.intake.length > 1 ? <div className="tab-list" aria-label="Choose a request type">
        {app.intake.map(item=><button type="button" key={item.key} aria-pressed={mode.key===item.key}
          className={mode.key===item.key?"selected":""} disabled={busy} onClick={()=>{
            if(mode.key===item.key)return;
            setOffer("");setData({});setSavedLink("");setError("");newAttempt();
            router.push("/request?mode="+item.key,{scroll:false});
          }}>{item.label}</button>)}
      </div> : null}
      {pass && mode.pass ? <p className="notice">A membership or class pass is linked. Use the email on that pass.</p> : null}
      {error ? <Failure>{error}</Failure> : null}
      {conflict?<button className="button subtle" type="button" onClick={()=>{newAttempt();setError("");}}>Start a new request attempt</button>:null}
      {savedLink ? <Link className="button primary" href={savedLink}>Open saved request</Link> : null}
    </div>
    <form className="panel request-form" onSubmit={submit}>
      {mode.catalog ? <fieldset className="catalog-group">
        <legend>{mode.catalogLabel}</legend>
        {!catalog&&!catalogError?<p className="muted" role="status">Loading availability…</p>:null}
        {catalogError?<><Failure>{"Service options could not be loaded. "+catalogError}</Failure>
          <button type="button" className="button subtle" onClick={()=>{setCatalogError("");setCatalogAttempt(attempt=>attempt+1);}}>Retry service list</button></>:null}
        {catalog && !offers.length ? <p className="empty-inline">There are no public options available right now.</p> : null}
        {offers.map((item) => <label key={item.id} className={"offer"+(offer === item.id ? " chosen" : "")}>
          <input type="radio" name="offer" value={item.id} checked={offer === item.id} required
            onChange={() => {if(offer&&offer!==item.id)newAttempt();setOffer(item.id);setData({});setError("");}}/>
          <span><strong>{item.title}</strong>
            {item.starts_at ? <small>{displayDate(item.starts_at,stringValue(item.detail.timezone))}</small> : null}
            {item.description ? <small>{item.description}</small> : null}</span>
          {item.amount_cents>0 ? <span className="offer-price">From {Money(item.amount_cents)}</span>:null}
        </label>)}
      </fieldset>:null}
      <div className="subhead"><h2>Contact details</h2></div>
      <div className="form-grid">
        <label className="field"><span>Name</span><input value={name} autoComplete="name" required maxLength={120} onChange={(event) => setName(event.target.value)}/></label>
        <label className="field"><span>Email</span><input value={email} type="email" autoComplete="email" required maxLength={254} onChange={(event) => setEmail(event.target.value)}/></label>
        <label className="field"><span>Mobile number (optional)</span><input value={phone} type="tel" autoComplete="tel" maxLength={35} onChange={(event) => {setPhone(event.target.value);setConsent(false);}}/></label>
        <label className="toggle-line"><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)}/>
          <span>Text me about this request<small>Message and data rates may apply. Reply STOP to opt out.</small></span>
        </label>
      </div>
      {fields.length ? <div className="subhead"><h2>Request details</h2></div> : null}
      {mode.key==="service"?<p className="muted">Optional visit window. Enter both times or leave both blank. The team will confirm the appointment.</p>:null}
      <div className="form-grid">
        {fields.map((field) => <FieldInput key={field.key} field={field} timezone={timezone}
          choices={field.key === "tier"||field.key === "addons" ? optionChoices(field.target ?? "") : undefined}
          value={data[field.key] ?? defaultValue(field)} change={(value) => setData((previous) => ({...previous,[field.key]:value}))}/>)}
        {mode.waitlist ? <label className="toggle-line wide"><input type="checkbox" checked={waitlist}
          onChange={(event) => setWaitlist(event.target.checked)}/><span>Join the waitlist if this time is full</span></label> : null}
        {mode.kind === "ticket" ? <label className="field wide"><span>Photo (optional)</span>
          <input type="file" aria-label="Photo (optional)" aria-describedby="ticket-photo-help" accept="image/png,image/jpeg,image/webp" onChange={(event) => setFile(event.target.files?.[0] ?? null)}/>
          <small id="ticket-photo-help">Use a photo smaller than 4 MB.</small></label> : null}
      </div>
      {fields.some((field) => field.type === "datetime") ? <p className="muted">Times shown in {timezone.replaceAll("_"," ")}.</p> : null}
      {privacyUrl?<p className="muted"><a href={privacyUrl} target="_blank" rel="noopener noreferrer">Privacy notice</a></p>:null}
      <div className="actions">
        <button className="button primary" type="submit" disabled={busy || conflict || !!savedLink || !!mode.catalog && (!selected||!!catalogError)}>
          {busy ? "Saving…" : mode.button}<Glyph name="right" size={17}/>
        </button>
      </div>
    </form>
  </main>;
}
