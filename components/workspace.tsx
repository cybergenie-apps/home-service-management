"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { Moon,Sun } from "lucide-react";
import { useRouter } from "next/navigation";
import { definition } from "@/lib/definition";
import type { AppDefinition, AppRecord, Conversion, Entity, Profile, RecordDraft } from "@/lib/model";
import { closedStates, isOperator, labelFor, stringValue } from "@/lib/model";
import { fieldToDraft } from "@/lib/validation";
import { ApiError, displayDate, Failure, Glyph, messageOf, Money, requestJson, Status } from "./ui";
import { WorkHours } from "./work-hours";
import { customStatus,orderedStatuses } from "@/lib/custom-fields";
import { SmsReview } from "./sms-review";
import { TodayBoard } from "./today-board";
import { BusinessReport } from "./business-report";
import { RecordEditor } from "./record-editor";
import { Calendar, Dashboard, Team } from "./workspace-views";

const app:AppDefinition = definition;
type WorkspaceData = {profile:Profile;records:AppRecord[];team:Profile[];zone:string;mode:"live"|"demo"|"disabled"};
type Editing = {key:string;kind:string;record?:AppRecord;initial?:RecordDraft};
const pendingCreateKey=(profile:string,kind:string)=>"home-service:create:"+profile+":"+kind;

import { DispatchBoard } from "./dispatch-board";

import { WorkspaceSearch } from "./workspace-search";

export function Workspace() {
  const router = useRouter();
  const [data,setData] = useState<WorkspaceData|null>(null);
  const [screen,setScreen] = useState("overview");
  const [search,setSearch] = useState("");
  const [filter,setFilter] = useState("");
  const [nav,setNav] = useState(false);
  const navTrigger=useRef<HTMLButtonElement>(null);
  const sidebar=useRef<HTMLElement>(null);
  const [error,setError] = useState("");
  const [editing,setEditing] = useState<Editing|null>(null);
  const [showOlder,setShowOlder] = useState(false);
  const [limit,setLimit] = useState(35);
  const [update,setUpdate] = useState("");
  const [dark,setDark]=useState(false);

  useEffect(() => {
    let active = true;
    requestJson<WorkspaceData>("workspace").then(async(value) => {
      if (!active) return;
      setData(value);
      try {setDark(localStorage.getItem("home-service-appearance-"+value.profile.id)==="dark");} catch {}
      const target = new URLSearchParams(window.location.search).get("record");
      const record = value.records.find(({id}) => id === target);
      if (record) {setScreen(record.kind);setEditing({key:record.id,kind:record.kind,record});}
      if(isOperator(value.profile)) {
        try{
          for(const entity of app.entities) {
            const storage=pendingCreateKey(value.profile.id,entity.key);
            const pending=sessionStorage.getItem(storage);
            if(!pending)continue;
            const info=JSON.parse(pending) as {requestId:string};
            const result=await requestJson<{record:AppRecord|null}>("record/attempt?request="+encodeURIComponent(info.requestId));
            if(result.record&&active){
              sessionStorage.removeItem(storage);
              setScreen(result.record.kind);setEditing({key:result.record.id,kind:result.record.kind,record:result.record});
              setUpdate("Recovered the record saved by the previous creation attempt.");
              break;
            }
          }
        }catch{/* Keep the pending identity so the original creation can be retried. */}
      }
    }).catch((error) => {
      if (!active) return;
      if (error instanceof ApiError && error.status === 401) router.replace("/sign-in");
      else setError(messageOf(error));
    });
    return () => { active = false; };
  },[router]);

  useEffect(()=>{
    if(!nav)return;
    const panel=sidebar.current;
    const overflow=document.body.style.overflow;
    document.body.style.overflow="hidden";
    panel?.querySelector<HTMLElement>(".sidebar-close")?.focus();
    const keydown=(event:KeyboardEvent)=>{
      if(event.key==="Escape"){
        event.preventDefault();setNav(false);requestAnimationFrame(()=>navTrigger.current?.focus());return;
      }
      if(event.key!=="Tab"||!panel)return;
      const focusable=[...panel.querySelectorAll<HTMLElement>("a[href],button:not([disabled]),[tabindex='0']")]
        .filter(element=>element.getClientRects().length>0);
      const first=focusable[0],last=focusable.at(-1);
      if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
    };
    const media=window.matchMedia("(max-width: 760px)");
    const resize=()=>{if(!media.matches)setNav(false);};
    document.addEventListener("keydown",keydown);
    media.addEventListener("change",resize);
    return ()=>{
      document.body.style.overflow=overflow;
      document.removeEventListener("keydown",keydown);
      media.removeEventListener("change",resize);
    };
  },[nav]);

  function closeNavigation(){
    setNav(false);requestAnimationFrame(()=>navTrigger.current?.focus());
  }

  async function refresh() {
    const next = await requestJson<WorkspaceData>("workspace");
    setData(next);
    return next;
  }
  function navigate(screen:string) {
    setScreen(screen);setSearch("");setFilter("");setLimit(35);setShowOlder(false);if(nav)closeNavigation();setUpdate("");
  }
  function open(record:AppRecord) {
    setEditing({key:record.id,kind:record.kind,record});
  }
  function begin(kind:string,initial?:RecordDraft) {
    let requestId=crypto.randomUUID();
    if(data)try{
      const stored=sessionStorage.getItem(pendingCreateKey(data.profile.id,kind));
      if(stored)requestId=(JSON.parse(stored) as {requestId:string}).requestId;
    }catch{}
    setEditing({key:requestId,kind,initial:{kind,title:"",...initial,requestId}});
  }
  function convert(record:AppRecord, action:Conversion) {
    const entity = app.entities.find(({key}) => key === action.target)!;
    const next:Record<string,unknown> = {};
    for (const [destination,source] of Object.entries(action.copy)) {
      const value = source === "$id" ? record.id : record.data[source];
      const field = entity.fields.find(({key}) => key === destination);
      if (field && value !== undefined) next[destination]=fieldToDraft(field,value);
    }
    begin(action.target,{kind:action.target,title:record.title,status:action.status,data:next,
      ...(record.kind==="plan"&&action.target==="job"?{occurrence:{plan:record.id,due:stringValue(record.data.next_due),version:record.version}}:{})});
  }
  async function saved(record:AppRecord) {
    setUpdate(labelFor(record.status) + " · " + record.title);
    setData((current) => current ? {...current,records:[record,...current.records.filter(({id}) => id!==record.id)]}:current);
    setEditing({key:record.id,kind:record.kind,record});
    await refresh().catch((error) => setError(messageOf(error)));
  }
  async function logout() {
    await requestJson("auth",{command:"logout"}).catch(() => undefined);
    router.replace("/sign-in");
  }

  if (!data) return <div className="workspace-loading">
    <Image src="/cyber-genie.png" width={44} height={44} alt=""/>
    {error ? <><Failure>{error}</Failure><Link href="/sign-in" className="button subtle">Sign in</Link></>
      : <p role="status">Opening {app.title}…</p>}
  </div>;

  const {profile,records,team,zone,mode} = data;
  const operator = isOperator(profile);
  const entity = app.entities.find((entry) => entry.key === screen);
  const current = entity ? records.filter((item) => item.kind === entity.key) : [];
  const totals = new Map(app.entities.map(({key}) => [
    key,records.filter((row) => row.kind === key && !closedStates.has(row.status)).length,
  ]));
  const filtered = current.filter((row) => {
    if (filter && row.status !== filter) return false;
    if (!showOlder && !filter && closedStates.has(row.status)) return false;
    const query = search.trim().toLowerCase();
    return !query || [row.title,row.status,stringValue(row.data.tags),records.find(({id}) => id === row.customer_id)?.title,
      records.find(({id}) => id === row.location_id)?.title].some((value) => value?.toLowerCase().includes(query));
  });
  const screenName = entity?.plural ?? ({overview:"Overview",today:"Today",dispatch:"Dispatch board",search:"Search workspace",calendar:"Calendar",reports:"Reports",hours:"Work hours",team:"Team access"}[screen] || app.title);
  const editorEntity = editing && app.entities.find(({key}) => key === editing.kind);
  const sections = [
    {id:"operations",label:"Operations"},
    {id:"people",label:"People"},
    {id:"configure",label:"Settings"},
  ];

  function toggleAppearance() {
    setDark(!dark);
    try {localStorage.setItem("home-service-appearance-"+profile.id,dark?"light":"dark");} catch {}
  }

  return <div className="workspace-shell" data-theme={dark?"dark":"light"}>
    {nav?<button type="button" className="nav-shade" onClick={closeNavigation} aria-label="Close menu" tabIndex={-1}/>:null}
    <aside id="workspace-sidebar" ref={sidebar} className={"sidebar"+(nav?" open":"")}
      role={nav?"dialog":undefined} aria-modal={nav||undefined} aria-label={nav?"Workspace navigation menu":undefined}>
      <div className="sidebar-heading"><Link className="side-product" href="/">
        <Image src="/cyber-genie.png" width={38} height={38} alt=""/>
        <span><strong>{app.title}</strong><small>Cyber Genie</small></span>
      </Link><button className="sidebar-close" type="button" aria-label="Close navigation" onClick={closeNavigation}><Glyph name="close"/></button></div>
      <nav aria-label="Workspace navigation">
        <div className="nav-group">
          <button className={screen==="overview"?"selected":""} aria-current={screen==="overview"?"page":undefined}
            onClick={() => navigate("overview")}><Glyph name="overview"/><span>Overview</span></button>
          {operator?<button type="button" className={screen==="today"?"selected":""} onClick={()=>navigate("today")}>
            <Glyph name="activity"/><span>Today</span></button>:null}
          {operator ? <button type="button" className={screen==="dispatch"?"selected":""} aria-current={screen==="dispatch"?"page":undefined}
            onClick={()=>navigate("dispatch")}><Glyph name="tools"/><span>Dispatch board</span></button>:null}
          {operator?<button type="button" className={screen==="search"?"selected":""} onClick={()=>navigate("search")}>
            <Glyph name="search"/><span>Search workspace</span></button>:null}
          <button className={screen==="calendar"?"selected":""} aria-current={screen==="calendar"?"page":undefined}
            onClick={() => navigate("calendar")}><Glyph name="calendar"/><span>Calendar</span></button>
        </div>
        {sections.map((group) => {
          const items = app.entities.filter((item) => item.section === group.id && (operator || records.some((row) => row.kind === item.key)));
          return items.length ? <div className="nav-group" key={group.id}>
            <p>{group.label}</p>
            {items.map((entry) => <button key={entry.key} type="button" data-testid={"nav-"+entry.key}
              className={screen===entry.key?"selected":""} aria-current={screen===entry.key?"page":undefined}
              onClick={() => navigate(entry.key)} title={entry.plural}>
              <Glyph name={entry.icon}/><span>{entry.plural}</span>
              {app.focus.includes(entry.key) && totals.get(entry.key) ? <small>{totals.get(entry.key)}</small>:null}
            </button>)}
          </div> : null;
        })}
        {operator ? <div className="nav-group extra">
          <button className={screen==="reports"?"selected":""} onClick={() => navigate("reports")}><Glyph name="activity"/><span>Reports</span></button>
          <button className={screen==="hours"?"selected":""} onClick={()=>navigate("hours")}><Glyph name="clock"/><span>Work hours</span></button>
          {["owner","manager"].includes(profile.role) ? <button className={screen==="team"?"selected":""}
            onClick={() => navigate("team")}><Glyph name="settings"/><span>Team access</span></button>:null}
        </div>:null}
      </nav>
      <div className="sidebar-footer"><span className="person-mark">{profile.name.slice(0,1)}</span>
        <span><strong>{profile.name}</strong><small>{labelFor(profile.role)}</small></span>
        <button type="button" className="sign-out" onClick={logout}>Sign out</button>
      </div>
    </aside>
    <div className="workspace-main" inert={nav}>
      <header className="workspace-header">
        <div className="breadcrumb"><button ref={navTrigger} className="button icon subtle nav-trigger" aria-label="Open navigation" aria-expanded={nav}
          aria-controls="workspace-sidebar" onClick={() => setNav(true)}>
          <Glyph name="menu"/></button><span>Workspace</span><Glyph name="chevron" size={13}/><strong>{screenName}</strong></div>
        <div className="header-actions">
          {mode === "demo" ? <span className="environment"><span/>Local demo</span> : null}
          <button type="button" className="button subtle small icon" aria-pressed={dark} aria-label="Dark workspace appearance"
            title={dark?"Switch to light appearance":"Switch to dark appearance"} onClick={toggleAppearance}>
            {dark?<Sun size={16} aria-hidden="true"/>:<Moon size={16} aria-hidden="true"/>}</button>
          <Link className="button subtle small" href="/request">Public page <Glyph name="right" size={15}/></Link>
        </div>
      </header>
      <main className="workspace-content">
        {error ? <Failure>{error}</Failure> : null}
        {update ? <div className="notice subtle-note" role="status"><Glyph name="check" size={16}/>{update}
          <button className="icon plain" aria-label="Dismiss status" onClick={() => setUpdate("")}><Glyph name="close" size={14}/></button></div>:null}
        {screen==="overview" ? <Dashboard profile={profile} records={records} zone={zone} onOpen={open} onNavigate={navigate}
          onAdd={() => begin(app.focus[0])}/>:null}
        {screen==="overview"&&["owner","manager"].includes(profile.role)?<SmsReview records={records}/>:null}
        {screen==="dispatch" && operator ? <DispatchBoard records={records} zone={zone} onOpen={open} reload={refresh}/>:null}
        {screen==="search" && operator?<WorkspaceSearch onOpen={open}/>:null}
        {screen==="calendar" ? <Calendar records={records} zone={zone} onOpen={open}/>:null}
        {screen==="today" && operator?<TodayBoard records={records} profile={profile} zone={zone} onOpen={open}/>:null}
        {screen==="hours" && operator?<WorkHours zone={zone} records={records} people={team}/>:null}
        {screen==="reports" && operator ? <BusinessReport records={records} zone={zone} onOpen={open}/>:null}
        {screen==="team" && operator ? <Team team={team} records={records} profile={profile} mode={mode} refresh={refresh}/>:null}
        {entity ? <>
          <div className="view-heading">
            <div><h1>{entity.plural}</h1><p>{entity.description}</p></div>
            {operator ? <button className="button primary" type="button" onClick={() => begin(entity.key)}>
              <Glyph name="plus"/> New {entity.label.toLowerCase()}</button> : null}
          </div>
          <RecordsTable key={entity.key} entity={entity} records={records} filtered={filtered} search={search} filter={filter}
            zone={zone} operator={operator} older={showOlder} limit={limit} onSearch={setSearch} onFilter={setFilter}
            onOlder={setShowOlder} onLimit={() => setLimit((value) => value+35)} onOpen={open} reload={refresh}/>
        </>:null}
      </main>
    </div>
    {editing && editorEntity ? <RecordEditor key={editing.key} entity={editorEntity} record={editing.record}
      initial={editing.initial} records={records} people={team} profile={profile} zone={zone} mode={mode}
      onClose={() => setEditing(null)} onSave={saved} onConvert={convert} onOpen={open}
      onReadback={row=>setEditing(current=>current?.record?.id===row.id&&current.record.version<=row.version?{...current,record:row}:current)} reload={refresh}/> : null}
  </div>;
}

type TableProps = {
  entity:Entity; records:AppRecord[]; filtered:AppRecord[]; search:string;filter:string;zone:string;operator:boolean;older:boolean;limit:number;
  onSearch:(value:string)=>void;onFilter:(value:string)=>void;onOlder:(value:boolean)=>void;onLimit:()=>void;
  onOpen:(record:AppRecord)=>void;reload:()=>Promise<unknown>;
};
type ImportResult = {row:number;title:string;status:string;detail?:string};

function RecordsTable({entity,records,filtered,search,filter,zone,operator,older,limit,onSearch,onFilter,onOlder,onLimit,onOpen,reload}:TableProps) {
  const [importOpen,setImportOpen] = useState(false);
  const [file,setFile] = useState("");
  const [importResult,setImportResult] = useState<ImportResult[]>([]);
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  async function importCsv(preview:boolean) {
    setBusy(true);setError("");
    try {
      setImportResult(await requestJson<ImportResult[]>("import",{kind:entity.key,csv:file,preview}));
      if(!preview) await reload();
    } catch(error) {setError(messageOf(error));}
    finally {setBusy(false);}
  }
  const statusLabels=customStatus(records,entity.key);
  const hasSchedule = entity.fields.some((field) => field.key === "starts_at") || !!entity.reserve?.occurrence;
  const hasMoney = entity.fields.some((field) => field.key === "amount") || !!entity.payments;
  return <div className="panel records-panel">
    <div className="table-toolbar">
      <label className="search-box"><Glyph name="search"/><input aria-label={"Search "+entity.plural.toLowerCase()}
        placeholder={"Search "+entity.plural.toLowerCase()+"…"} value={search} onChange={(event) => onSearch(event.target.value)}/></label>
      <select aria-label="Filter by status" value={filter} onChange={(event) => onFilter(event.target.value)}>
        <option value="">All active statuses</option>
        {orderedStatuses(entity.states,statusLabels).map((state) => <option key={state} value={state}>{statusLabels.get(state)?.label||labelFor(state)}</option>)}
      </select>
      <label className="toggle-line toolbar-toggle"><input type="checkbox" checked={older} onChange={(event) => onOlder(event.target.checked)}/><span>Archived</span></label>
      {operator ? <div className="table-actions">
        <button className="button subtle small" onClick={() => {setImportOpen(!importOpen);setError("");setImportResult([]);setFile("");}}>Import CSV</button>
        <a className="button subtle small" href={"/api/export?kind="+entity.key}><Glyph name="download" size={16}/> Export</a>
      </div>:null}
    </div>
    {importOpen ? <div className="import-panel">
      <h2>Import {entity.plural.toLowerCase()}</h2><p>Use the exported columns as a template. Review rows before importing.</p>
      <input aria-label="CSV file" type="file" accept=".csv,text/csv" onChange={async (event) => {
        const upload=event.target.files?.[0]; if(upload){setFile(await upload.text());setImportResult([]);}
      }}/>
      {error ? <Failure>{error}</Failure>:null}
      <div className="actions">
        <button className="button subtle" onClick={() => importCsv(true)} disabled={!file||busy}>Preview rows</button>
        <button className="button primary" onClick={() => importCsv(false)} disabled={busy||!importResult.some(({status}) => status==="ready")}>Import valid rows</button>
      </div>
      {importResult.length ? <ul className="import-results">{importResult.map((row) => <li key={row.row}>{row.row}. {row.title} · {row.status}
        {row.detail ? " · "+row.detail:""}</li>)}</ul>:null}
    </div>:null}
    {filtered.length ? <div className="table-scroll"><table>
      <thead><tr><th scope="col">{entity.label}</th><th scope="col">Status</th>
        {hasSchedule ? <th scope="col">Scheduled</th>:null}
        {hasMoney ? <th scope="col" className="numeric">Total</th>:null}
        <th scope="col" className="column-updated">Updated</th><th scope="col"><span className="sr-only">Open</span></th></tr></thead>
      <tbody>{filtered.slice(0,limit).map((row) => {
        const detail = records.find(({id}) => id === row.customer_id)?.title ??
          records.find(({id}) => id === row.location_id)?.title ?? stringValue(row.data.description);
        return <tr key={row.id}>
          <td><button type="button" className="table-record" onClick={() => onOpen(row)}>
            <span className="record-mark"><Glyph name={entity.icon} size={17}/></span>
            <span><strong>{row.title}</strong>{detail ? <small>{detail}</small>:null}</span></button></td>
          <td><Status value={row.status} label={statusLabels.get(row.status)?.label} tone={statusLabels.get(row.status)?.tone}/></td>
          {hasSchedule ? <td className="nowrap">{displayDate(row.starts_at,stringValue(row.data.timezone)||zone)}</td>:null}
          {hasMoney ? <td className="numeric">{row.amount_cents ? Money(row.amount_cents) : "—"}</td>:null}
          <td className="muted nowrap column-updated">{displayDate(row.updated_at,zone,false)}</td>
          <td><button className="button quiet icon" aria-label={"Open "+row.title} onClick={() => onOpen(row)}><Glyph name="chevron" size={16}/></button></td>
        </tr>;
      })}</tbody>
    </table></div> : <div className="empty-state"><span className="feature-icon"><Glyph name={entity.icon} size={22}/></span>
      <h2>No {entity.plural.toLowerCase()} to show</h2><p>{search||filter ? "Try another search or status.":"New records will appear here as they are created."}</p></div>}
    {filtered.length > limit ? <div className="table-footer"><button className="button subtle" onClick={onLimit}>Show more</button></div>:null}
    {filtered.length ? <div className="record-count">{filtered.length} {filtered.length === 1 ? "record" : "records"}</div>:null}
  </div>;
}
