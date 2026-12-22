"use client";
import { useEffect,useState } from "react";
import { numberValue,stringValue,type AppRecord,type Profile } from "@/lib/model";
import { byTechnician,dispatchJobs } from "@/lib/dispatch";
import { displayDate,Glyph,Money,requestJson } from "./ui";

const widgets=["visits","load","invoices","cash"] as const;
type Widget=typeof widgets[number];
export function TodayBoard({records,profile,zone,onOpen}:{records:AppRecord[];profile:Profile;zone:string;onOpen:(row:AppRecord)=>void}) {
  const financial=["owner","manager"].includes(profile.role);
  const setting="home-service-today-order-"+profile.id;
  const [day]=useState(()=>new Intl.DateTimeFormat("sv-SE",{dateStyle:"short",timeZone:zone}).format(new Date()));
  const [order,setOrder]=useState<Widget[]>(()=>{
    try {
      const saved:unknown=JSON.parse(localStorage.getItem(setting)||"null");
      if(Array.isArray(saved)&&saved.length===widgets.length&&widgets.every(value=>saved.includes(value)))return saved as Widget[];
    }catch{}
    return [...widgets];
  });
  const [cash,setCash]=useState<number>();
  useEffect(()=>{
    if(!financial)return;
    let active=true;
    requestJson<{metrics:{label:string;value:number}[]}>("business-report?from="+day+"&through="+day)
      .then(result=>{if(active)setCash(result.metrics.find(row=>row.label==="Net receipts")?.value);})
      .catch(()=>{if(active)setCash(undefined);});
    return ()=>{active=false;};
  },[day,financial]);
  const jobs=dispatchJobs(records,day,zone);
  const invoices=records.filter(row=>row.kind==="invoice"&&["open","overdue"].includes(row.status)&&row.data.payment_status!=="needs_review"&&row.amount_cents>numberValue(row.data.paid_cents));
  const staff=records.filter(row=>row.kind==="technician"&&row.status==="active");
  const shown=order.filter(key=>financial||!["invoices","cash"].includes(key));
  const titles:Record<Widget,string>={visits:"Visits today",load:"Technician load",invoices:"Open invoices",cash:"Net receipts today"};
  function reorder(key:Widget,direction:number) {
    const position=order.indexOf(key);
    const next=order.indexOf(shown[shown.indexOf(key)+direction]);
    if(next<0)return;
    const moved=[...order];
    [moved[next],moved[position]]=[moved[position],moved[next]];
    try{localStorage.setItem(setting,JSON.stringify(moved));}catch{}
    setOrder(moved);
  }
  return <>
    <div className="view-heading"><div><h1>Today</h1><p>{day} · {zone.replaceAll("_"," ")}</p></div></div>
    {financial&&records.some(row=>row.kind==="invoice"&&row.data.payment_status==="needs_review")?
      <p className="notice">Some invoice payments require reconciliation. Review payment history before collecting these balances.</p>:null}
    <div className="today-grid">{shown.map((key,index)=><section key={key} className="panel feed-panel">
      <div className="panel-heading"><h2>{titles[key]}</h2><div className="actions">
        <button type="button" className="button subtle small" aria-label={"Move "+titles[key]+" earlier"} disabled={index===0}
          onClick={()=>reorder(key,-1)}><Glyph name="left" size={14}/></button>
        <button type="button" className="button subtle small" aria-label={"Move "+titles[key]+" later"} disabled={index===shown.length-1}
          onClick={()=>reorder(key,1)}><Glyph name="right" size={14}/></button>
      </div></div>
      {key==="visits" ? jobs.map(job=><button type="button" className="feed-item" key={job.id} onClick={()=>onOpen(job)}>
        <span><strong>{job.title}</strong><small>{displayDate(job.starts_at,stringValue(job.data.timezone)||zone)}</small></span>
      </button>):null}
      {key==="visits"&&!jobs.length?<p className="empty-inline">No visits scheduled.</p>:null}
      {key==="load"?staff.map(tech=><button type="button" className="feed-item" key={tech.id} onClick={()=>onOpen(tech)}>
        <span>{tech.title}</span><strong>{byTechnician(jobs,tech.id).length} visits</strong>
      </button>):null}
      {key==="load"&&!staff.length?<p className="empty-inline">No technician schedules.</p>:null}
      {key==="invoices"?<>
        <p><strong>{Money(invoices.reduce((sum,row)=>sum+row.amount_cents-numberValue(row.data.paid_cents),0))}</strong> to collect</p>
        {invoices.slice(0,8).map(row=><button type="button" className="feed-item" key={row.id} onClick={()=>onOpen(row)}>
          <span>{row.title}</span><strong>{Money(row.amount_cents-numberValue(row.data.paid_cents))}</strong></button>)}</>:null}
      {key==="cash"?<p>{cash===undefined?"Receipt totals are unavailable.":Money(cash)}</p>:null}
    </section>)}</div>
  </>;
}
