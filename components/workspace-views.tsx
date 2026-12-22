"use client";

import { useState, type FormEvent } from "react";
import { definition } from "@/lib/definition";
import type { AppDefinition, AppRecord, Profile } from "@/lib/model";
import { closedStates, isOperator, labelFor, numberValue, stringValue } from "@/lib/model";
import { displayDate, Failure, Glyph, messageOf, Money, requestJson, Status } from "./ui";

const app:AppDefinition = definition;
type RecordView = {records:AppRecord[];zone:string;onOpen:(record:AppRecord)=>void};

export function Dashboard({records,zone,onOpen,onNavigate,onAdd,profile}:RecordView & {
  onNavigate:(screen:string)=>void;onAdd:()=>void;profile:Profile;
}) {
  const now = new Date().toISOString();
  const scheduled = records.filter((row) => row.starts_at && row.starts_at >= now && !closedStates.has(row.status))
    .sort((a,b) => a.starts_at!.localeCompare(b.starts_at!)).slice(0,5);
  const active = records.filter((row) => app.focus.includes(row.kind) && !closedStates.has(row.status))
    .sort((a,b) => b.updated_at.localeCompare(a.updated_at)).slice(0,6);
  return <>
    <div className="view-heading overview-title">
      <div><h1>Overview</h1><p>{app.workspaceIntro}</p></div>
      {isOperator(profile) ? <button className="button primary" onClick={onAdd}><Glyph name="plus"/> New {app.entities.find(({key}) => key === app.focus[0])!.label.toLowerCase()}</button>:null}
    </div>
    <div className="stat-grid">
      {app.metrics.map((metric) => <button type="button" key={metric.label} className="panel stat-card" onClick={() => onNavigate(metric.kind)}>
        <span className="stat-top"><span className="feature-icon"><Glyph name={metric.icon}/></span><Glyph name="chevron" size={16}/></span>
        <strong>{records.filter((row) => row.kind===metric.kind && metric.states.includes(row.status)).length}</strong><span>{metric.label}</span>
      </button>)}
    </div>
    <div className="overview-grid">
      <section className="panel feed-panel">
        <div className="panel-heading"><div><h2>Upcoming schedule</h2><p>Scheduled work at your locations.</p></div>
          <button className="button subtle small" onClick={() => onNavigate("calendar")}>View calendar <Glyph name="right" size={15}/></button></div>
        {scheduled.length ? <div className="feed-list">
          {scheduled.map((row) => <button type="button" key={row.id} className="feed-item" onClick={() => onOpen(row)}>
            <span className="feature-icon"><Glyph name="calendar" size={18}/></span>
            <span><strong>{row.title}</strong><small>{displayDate(row.starts_at,stringValue(row.data.timezone)||zone)}</small></span>
            <Status value={row.status}/>
          </button>)}
        </div> : <p className="empty-inline">Nothing scheduled yet.</p>}
      </section>
      <section className="panel feed-panel">
        <div className="panel-heading"><div><h2>Recently updated</h2><p>Open an item to pick up where you left off.</p></div></div>
        {active.length ? <div className="feed-list">
          {active.map((row) => <button type="button" key={row.id} className="feed-item" onClick={() => onOpen(row)}>
            <span className="record-mark"><Glyph name={app.entities.find(({key})=>key===row.kind)?.icon ?? "list"} size={17}/></span>
            <span><strong>{row.title}</strong><small>{app.entities.find(({key})=>key===row.kind)?.label}</small></span>
            <Status value={row.status}/>
          </button>)}
        </div>:<p className="empty-inline">Activity will appear here as you work.</p>}
      </section>
    </div>
  </>;
}

function isoDay(instant:Date,zone:string) {
  const parts = new Intl.DateTimeFormat("en-CA",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit"})
    .formatToParts(instant);
  const date = Object.fromEntries(parts.map(({type,value})=>[type,value]));
  return date.year+"-"+date.month+"-"+date.day;
}
function atDay(day:string,offset=0) {
  return new Date(Date.parse(day+"T12:00:00Z")+offset*86400000);
}

export function Calendar({records,zone,onOpen}:RecordView) {
  const [offset,setOffset] = useState(0);
  const [location,setLocation] = useState("");
  const locationRecord = records.find(({id})=>id===location);
  const activeZone = stringValue(locationRecord?.data.timezone) || zone;
  const firstDay = isoDay(new Date(),activeZone);
  const weekDay = atDay(firstDay).getUTCDay();
  const mondayOffset = -((weekDay+6)%7);
  const days = Array.from({length:7},(_,i) => atDay(firstDay,mondayOffset+i+offset*7));
  return <>
    <div className="view-heading">
      <div><h1>Calendar</h1><p>See bookings, visits, and work across your week.</p></div>
      <select aria-label="Calendar location" value={location} onChange={(event) => setLocation(event.target.value)}>
        <option value="">All locations</option>
        {records.filter((row)=>row.kind==="location").map((row)=><option key={row.id} value={row.id}>{row.title}</option>)}
      </select>
    </div>
    <section className="panel calendar-panel">
      <div className="panel-heading">
        <div><h2>{displayDate(days[0].toISOString(),"UTC",false)} – {displayDate(days[6].toISOString(),"UTC",false)}</h2>
          <p>{activeZone.replaceAll("_"," ")}</p></div>
        <div className="actions">
          <button className="button subtle icon" aria-label="Previous week" onClick={() => setOffset(offset-1)}><Glyph name="left"/></button>
          <button className="button subtle" onClick={() => setOffset(0)}>This week</button>
          <button className="button subtle icon" aria-label="Next week" onClick={() => setOffset(offset+1)}><Glyph name="right"/></button>
        </div>
      </div>
      <div className="week-grid">
        {days.map((day) => {
          const key = day.toISOString().slice(0,10);
          const entries = records.filter((row) => row.starts_at && !closedStates.has(row.status) &&
            (!location || row.location_id===location) && isoDay(new Date(row.starts_at),activeZone) === key)
            .sort((a,b)=>a.starts_at!.localeCompare(b.starts_at!));
          return <div className={"week-day"+(key === firstDay ? " today":"")} key={key}>
            <h3>{new Intl.DateTimeFormat("en-US",{timeZone:"UTC",weekday:"short",day:"numeric"}).format(day)}</h3>
            {entries.length ? entries.map((row)=><button type="button" className="calendar-event" key={row.id} onClick={()=>onOpen(row)}>
              <small>{new Intl.DateTimeFormat("en-US",{timeZone:activeZone,hour:"numeric",minute:"2-digit"}).format(new Date(row.starts_at!))}</small>
              <strong>{row.title}</strong><span>{labelFor(row.status)}</span>
            </button>):<p className="calendar-free">—</p>}
          </div>;
        })}
      </div>
    </section>
  </>;
}

export function Reports({records,zone}:{records:AppRecord[];zone:string}) {
  const [range,setRange] = useState("all");
  const [location,setLocation] = useState("");
  const [referenceTime] = useState(() => Date.now());
  const threshold = range==="all" ? "" : new Date(referenceTime-Number(range)*86400000).toISOString();
  const within = records.filter((row) => (!location || row.location_id === location) && row.created_at >= threshold);
  const operational = within.filter((row)=>app.entities.some((entity)=>entity.section==="operations" && entity.key===row.kind));
  const paid = operational.reduce((sum,row)=>sum+numberValue(row.data.paid_cents),0);
  const open = operational.filter((row)=>!closedStates.has(row.status) && !["paid","completed","closed","done","complete"].includes(row.status));
  const closed = operational.filter((row)=>["completed","complete","closed"].includes(row.status));
  const billable = operational.filter((row)=>row.data.billable).reduce((sum,row)=>sum+row.amount_cents,0);
  const completedHours = closed.length ? closed.reduce((sum,row) => sum +
    Math.max(0,(Date.parse(stringValue(row.data.completed_at) || row.updated_at) - Date.parse(row.created_at))/3600000),0)/closed.length : null;
  const groups = app.entities.filter(({section})=>section==="operations").map((entity)=>({
    entity,rows:within.filter((row)=>row.kind===entity.key),
  }));
  return <>
    <div className="view-heading"><div><h1>Reports</h1><p>Review volumes, outcomes, and recorded payments for the selected records.</p></div>
      <div className="actions"><select aria-label="Report date range" value={range} onChange={(event)=>setRange(event.target.value)}>
        <option value="all">All dates</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option>
      </select><select aria-label="Report location" value={location} onChange={(event)=>setLocation(event.target.value)}>
        <option value="">All locations</option>{records.filter((row)=>row.kind==="location").map((row)=><option key={row.id} value={row.id}>{row.title}</option>)}
      </select></div></div>
    <div className="stat-grid">
      {[["Open items",String(open.length),"inbox"],["Completed",String(closed.length),"check"],
        [app.slug==="tenant-maintenance"?"Billable work":"Recorded payments",Money(app.slug==="tenant-maintenance"?billable:paid),"wallet"],
        ["Average turnaround",completedHours===null?"—":completedHours.toFixed(1)+"h","clock"]].map(([label,value,icon])=><div className="panel stat-card" key={label}>
          <span className="feature-icon"><Glyph name={icon}/></span><strong>{value}</strong><span>{label}</span>
      </div>)}
    </div>
    <section className="panel">
      <div className="panel-heading"><div><h2>Workflow summary</h2><p>Reporting time zone {zone.replaceAll("_"," ")}.</p></div></div>
      <div className="table-scroll"><table><thead><tr><th>Workflow</th><th>Records</th><th>Status breakdown</th><th className="numeric">Paid</th><th>Data</th></tr></thead>
        <tbody>{groups.map(({entity,rows})=><tr key={entity.key}>
          <td><strong>{entity.plural}</strong></td><td>{rows.length}</td><td>{entity.states.map((state)=>[state,rows.filter((row)=>row.status===state).length] as const)
            .filter(([,count])=>count>0).map(([state,count])=><span className="breakdown" key={state}>{labelFor(state)} {count}</span>)}</td>
          <td className="numeric">{Money(rows.reduce((sum,row)=>sum+numberValue(row.data.paid_cents),0))}</td>
          <td><a className="button subtle small" href={"/api/export?kind="+entity.key}>Export all</a></td>
        </tr>)}</tbody></table></div>
    </section>
  </>;
}

export function Team({team,records,profile,mode,refresh}:{team:Profile[];records:AppRecord[];profile:Profile;mode:string;refresh:()=>Promise<unknown>}) {
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [sent,setSent] = useState(false);
  const [role,setRole] = useState("staff");
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();setBusy(true);setError("");setSent(false);
    const form = new FormData(event.currentTarget);
    try {
      await requestJson("team",{name:form.get("name"),email:form.get("email"),role,
        location:form.get("location") || undefined,customer:form.get("customer") || undefined});
      setSent(true);
      await refresh();
    } catch(error){setError(messageOf(error));}
    finally {setBusy(false);}
  }
  return <>
    <div className="view-heading"><div><h1>Team access</h1><p>Manage who can work in this installation and what they can see.</p></div></div>
    <div className="overview-grid">
      <section className="panel feed-panel">
        <div className="panel-heading"><div><h2>Team members</h2><p>Active staff and vendor accounts.</p></div></div>
        <div className="feed-list">{team.map((person)=><div className="feed-item" key={person.id}>
          <span className="record-mark">{person.name.slice(0,1)}</span><span><strong>{person.name}</strong><small>{labelFor(person.role)}</small></span>
        </div>)}</div>
      </section>
      <form className="panel pad" onSubmit={submit}><h2>Invite a user</h2>
        {mode!=="live" ? <p className="notice">Email invitations become available with the configured Supabase mail setup.</p>:null}
        {error?<Failure>{error}</Failure>:null}{sent?<p className="notice" role="status">Invitation sent.</p>:null}
        <div className="form-grid">
          <label className="field"><span>Name</span><input name="name" required maxLength={120}/></label>
          <label className="field"><span>Email</span><input type="email" name="email" required/></label>
          <label className="field"><span>Role</span><select name="role" value={role} onChange={(event)=>setRole(event.target.value)}>
            {profile.role==="owner"?<option value="manager">Manager</option>:null}
            <option value="staff">Staff</option><option value="vendor">Vendor</option><option value="technician">Field technician</option><option value="customer">Customer</option>
          </select></label>
          {role==="customer"?<label className="field"><span>Customer record</span><select name="customer" required>
            <option value="">Choose a customer</option>{records.filter((row)=>row.kind==="customer").map((row)=><option key={row.id} value={row.id}>{row.title}</option>)}
          </select></label>:role==="manager"?<p className="muted">Managers have access to all locations.</p>:<label className="field"><span>Location access</span><select name="location">
            <option value="">All locations</option>{records.filter((row)=>row.kind==="location").map((row)=><option key={row.id} value={row.id}>{row.title}</option>)}
          </select></label>}
        </div>
        <button className="button primary" disabled={busy||mode!=="live"} type="submit">Send invitation</button>
      </form>
    </div>
  </>;
}
