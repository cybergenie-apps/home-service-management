import { admin,must } from "./database";
import { numberValue,stringValue,type AppRecord,type Profile } from "./model";
import { assertOperator,defaultZone } from "./records";
import { z } from "zod";
import { AppError,parse,toInstant,uuid } from "./validation";

type Row={id:string;title:string;group:string;date:string;status:string;count:number|null;capacity:number|null;value:number;cash:number};
type Metrics={label:string;value:number;money?:boolean}[];
const kinds=["job","invoice"];
const paymentReport=true;
export async function businessReport(profile:Profile,query:URLSearchParams) {
  assertOperator(profile);
  const params=parse(z.object({from:z.iso.date(),through:z.iso.date(),location:uuid.or(z.literal("")).default(""),
    detail:z.string().max(180).default("")}),Object.fromEntries(query));
  if(params.through<params.from || Date.parse(params.through)-Date.parse(params.from)>366*86400000)
    throw new AppError("Choose a range of up to 367 calendar days.");
  const date=new Intl.DateTimeFormat("sv-SE",{timeZone:defaultZone,dateStyle:"short"});
  const from=toInstant(params.from+"T00:00",defaultZone);
  const end=new Date(Date.parse(params.through+"T00:00:00Z")+86400000).toISOString().slice(0,10);
  const through=toInstant(end+"T00:00",defaultZone);
  const scope=profile.role==="staff" && profile.location_id ? profile.location_id : params.location;
  const db=admin();
  let select=db.from("app_records").select("*").in("kind",kinds)
    .or("and(starts_at.gte."+from+",starts_at.lt."+through+"),and(created_at.gte."+from+",created_at.lt."+through+"),and(updated_at.gte."+from+",updated_at.lt."+through+")")
    .limit(1000);
  if(scope) select=select.eq("location_id",scope);
  const records=must(await select) as AppRecord[];
  const ids=[...new Set(records.flatMap(row=>[row.parent_id,row.assignee_id,stringValue(row.data.activity),stringValue(row.data.instructor)].filter((id):id is string=>!!id)))];
  const team=ids.length?must(await db.from("app_profiles").select("id,name").in("id",ids)):[];
  const recordIndex=new Map(records.map(row=>[row.id,row]));
  const teamIndex=new Map((team??[]).map(row=>[row.id,row.name]));
  const balances=new Map<string,number>();
  const inside=(stamp:string|null)=>!!stamp && Date.parse(stamp)>=Date.parse(from) && Date.parse(stamp)<Date.parse(through);
  const reportCash=paymentReport && ["owner","manager"].includes(profile.role);
  if(reportCash) {
    const paymentRows=must(await db.from("app_payments").select("id,record_id,amount,refunded").in("status",["paid","refunded"])
      .gte("paid_at",from).lt("paid_at",through).limit(1000))??[];
    const additionalIds=[...new Set(paymentRows.map(row=>row.record_id).filter(id=>!recordIndex.has(id)))];
    for(let index=0;index<additionalIds.length;index+=125){
      let query=db.from("app_records").select("*").in("id",additionalIds.slice(index,index+125)).in("kind",kinds);
      if(scope) query=query.eq("location_id",scope);
      for(const row of (must(await query)??[]) as AppRecord[]) recordIndex.set(row.id,row);
    }
    const excess=new Map<string,number>();
    const qualified=paymentRows.filter(row=>recordIndex.has(row.record_id));
    for(let i=0;i<qualified.length;i+=125) {
      const credits=must(await db.from("app_home_credits").select("source_payment,amount")
        .in("source_payment",qualified.slice(i,i+125).map(row=>row.id)).is("reversed_at",null))??[];
      for(const entry of credits)if(entry.source_payment)excess.set(entry.source_payment,entry.amount);
    }
    for(const row of qualified) balances.set(row.record_id,(balances.get(row.record_id)??0)+row.amount-row.refunded+(excess.get(row.id)??0));
  }
  const rows:Row[]=[];
  const metrics:Metrics=[];
  const detail=params.detail.trim().toLowerCase();
  const matches=(values:unknown[])=>!detail || values.some(value=>stringValue(value).toLowerCase().includes(detail));
  const metricsSource=Array.from(recordIndex.values());
  let visits=0,remaining=0,overdue=0,cash=0,review=0;
  for(const row of metricsSource) {
    const technician=teamIndex.get(row.assignee_id??"")||"Unassigned";
    if(!matches([technician])) continue;
    const needsReview=row.kind==="invoice"&&row.data.payment_status==="needs_review";
    if(needsReview)review++;
    const open=["open","overdue"].includes(row.status)&&!needsReview;
    const value=row.kind==="invoice" && open?Math.max(0,row.amount_cents-numberValue(row.data.paid_cents)):0;
    const receipt=balances.get(row.id)??0;
    if(row.kind==="job" && inside(row.starts_at) && !["cancelled","archived"].includes(row.status)) visits++;
    else if(row.kind==="job")continue;
    remaining+=value;cash+=receipt;
    if(row.status==="overdue")overdue+=value;
    rows.push({id:row.id,title:row.title,date:date.format(new Date(row.starts_at??row.created_at)),status:needsReview?"needs_review":row.status,
      group:row.kind==="invoice"?"Invoice":technician,count:null,capacity:null,value,cash:receipt});
  }
  metrics.push({label:"Visits scheduled",value:visits},{label:"Outstanding for matching invoices",value:remaining,money:true},
    {label:"Past due for matching invoices",value:overdue,money:true});
  if(reportCash)metrics.push({label:"Net receipts",value:cash,money:true});
  if(review)metrics.push({label:"Invoices requiring payment review",value:review});
  rows.sort((a,b)=>b.date.localeCompare(a.date)||a.title.localeCompare(b.title));
  return {rows,metrics,scopeLimited:records.length>=1000,reportCash};
}
