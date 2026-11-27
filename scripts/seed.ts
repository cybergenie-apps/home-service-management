import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { admin, integrationsMode, must } from "../lib/database";
import { definition, prepareRecord, writePrepared } from "../lib/records";
import { stableUuid } from "../lib/operations";
import type { AppRecord, Profile, RecordDraft } from "../lib/model";

if (existsSync(".env.local")) loadEnvFile(".env.local");
if (integrationsMode() !== "demo") throw new Error("The seed script only runs with local demo integrations.");
const db = admin();
const ids:Record<string,string> = {};
const password = "LocalDemo-2026!";
const ownerEmail = "owner@example.test";
const vendorEmail = "vendor@example.test";
const guestEmail = "member@example.test";
const otherEmail = "other-member@example.test";
const scopedEmail = "staff@example.test";
const when = (days:number,hours=17) => {
  const day = new Date();
  day.setUTCDate(day.getUTCDate()+days);
  day.setUTCHours(hours,0,0,0);
  return day.toISOString();
};

async function add(key:string,kind:string,title:string,status?:string,data?:Record<string,unknown>) {
  const id = stableUuid("demo:"+definition.slug+":"+key);
  ids[key] = id;
  const existing = must(await db.from("app_records").select("*").eq("id",id).maybeSingle()) as AppRecord|null;
  if (existing) return existing;
  const input:RecordDraft = {id,kind,title,status,data};
  return writePrepared(db,await prepareRecord(db,input),undefined,{origin:"demo"});
}

async function login(email:string,name:string,role:Profile["role"],customer?:string,location?:string) {
  const auth = await db.auth.admin.listUsers({perPage:200,page:1});
  if (auth.error) throw new Error("The local Auth service did not return users. Check the containers.");
  let id = auth.data.users.find((user)=>user.email===email)?.id;
  if (!id) {
    const result = await db.auth.admin.createUser({email,password,email_confirm:true,user_metadata:{name}});
    if (result.error || !result.data.user) throw new Error("Could not create the synthetic Auth user.");
    id = result.data.user.id;
  }
  must(await db.from("app_profiles").upsert({id,name,role,customer_id:customer??null,location_id:location??null,active:true}));
  return id;
}

const locationName = ({
  "venue-booking":"Harbor Hall","home-service-ops":"Greenline Service Office","tenant-maintenance":"Juniper Executive Center",
  "tour-booking":"Harbor Outfitters","studio-booking":"Oak and Tide Studio",
} as Record<string,string>)[definition.slug];
const site = await add("site","location",locationName,"active",{timezone:"America/Los_Angeles",address:"100 Demo Avenue",
  description:"Synthetic location used for local evaluation.",emergency_notes:"Contact the building office for urgent access.",
  after_hours_phone:"+14155550117"});
const remote = await add("remote","location","North location","active",{timezone:"America/New_York",address:"200 Demo Avenue"});
const member = await add("member","customer","Avery Morgan","active",{email:guestEmail,phone:"+14155550101",sms_consent:true,company:"Avery Design"});
const other = await add("other","customer","Rowan Ellis","active",{email:otherEmail,phone:"+14155550103"});
const owner = await login(ownerEmail,"Riley Chen","owner");
const vendor = await login(vendorEmail,"Sam Rivera","vendor");
const staff = await login(scopedEmail,"Alex Porter","staff",undefined,site.id);
const memberUser = await login(guestEmail,"Avery Morgan","customer",member.id);
const otherUser = await login(otherEmail,"Rowan Ellis","customer",other.id);
const base = {customer:member.id,location:site.id};

if (definition.slug === "venue-booking") {
  const garden = await add("space","space","Garden Room","active",{location:site.id,capacity:1,guest_capacity:72,amount:"450"});
  const loft = await add("loft","space","The Loft","active",{location:site.id,capacity:1,guest_capacity:32});
  const menu = await add("menu","menu","Family-style supper","active",{amount:"68",
    line_items:[{description:"Seasonal supper service",quantity:1,price:"68"}],dietary:"Vegetarian option available."});
  await add("offer","package","Supper Club Package","active",{location:site.id,space:garden.id,description:"Private room and dinner service for small groups.",
    amount:"1200",deposit:"300",guest_capacity:40,contract:"A signed acceptance and deposit secure the event.",public:true});
  await add("primary","event","Harbor team dinner","confirmed",{...base,spaces:[loft.id],menus:[menu.id],starts_at:when(3),ends_at:when(3,21),
    guests:26,occasion:"Team dinner",amount:"1800",deposit:"400",production:"17:30 setup. 18:30 dinner service."});
  await add("second","event","Garden reception","held",{...base,spaces:[garden.id],starts_at:when(7),ends_at:when(7,21),guests:36,amount:"2400"});
  await add("inquiry","inquiry","Quarterly team gathering","new",{...base,guests:24,occasion:"Dinner",starts_at:when(5),ends_at:when(5,21)});
  await add("otherRecord","inquiry","Other contact inquiry","new",{customer:other.id,location:remote.id,guests:12});
  await add("task","task","Check final guest count","open",{event:ids.primary,location:site.id,assignee:owner,starts_at:when(2),priority:"High"});
}
if (definition.slug === "home-service-ops") {
  const technician = await add("technician","technician","Riley Chen","active",{location:site.id,assignee:owner,capacity:1,specialty:"HVAC"});
  const service = await add("offer","service","Seasonal tune-up","active",{location:site.id,description:"Routine HVAC service and inspection.",
    amount:"119",duration:60,public:true,
    required_steps_template:"Inspect thermostat\nReplace filter\nVerify system operation"});
  await add("item","price_item","Standard service visit","active",{code:"VISIT",amount:"119",type:"Service"});
  await add("primary","job","Filter and thermostat service","scheduled",{...base,service:service.id,technicians:[technician.id],assignee:owner,
    starts_at:when(2),ends_at:when(2,18),amount:"119",checklist:"Inspect thermostat\nReplace filter",address:"100 Demo Avenue"});
  await add("invoice","invoice","Airflow inspection invoice","open",{...base,amount:"160",due_on:when(10).slice(0,10)});
  await add("second","estimate","Duct repair estimate","sent",{...base,amount:"250",notes:"Repair two ducts and check airflow."});
  await add("request","request","Service visit near downtown","new",{...base,service:service.id,notes:"Please call before arrival."});
  await add("otherRecord","request","Other contact service request","new",{customer:other.id,location:remote.id});
  await add("plan","plan","Quarterly filter change","active",{...base,service:service.id,next_due:when(10).slice(0,10),interval_days:90});
}
if (definition.slug === "tenant-maintenance") {
  const suite = await add("offer","unit","Suite 204 · Executive office","active",{location:site.id,unit_type:"Executive suite",code:"204",floor:"2",customer:member.id,public:true});
  const otherUnit = await add("otherUnit","unit","Suite 302 · Executive office","active",{location:remote.id,unit_type:"Executive suite",code:"302",customer:other.id,public:true});
  const common = await add("common","unit","Main lobby","active",{location:site.id,unit_type:"Shared area",code:"L01",public:true});
  const asset = await add("asset","asset","Lobby air handler","active",{location:site.id,unit:common.id,serial:"DEMO-AHU-1"});
  const company = await add("vendorCompany","vendor_company","West Bay Mechanical","active",{email:vendorEmail,assignee:vendor,specialty:"HVAC",location:site.id});
  await add("primary","ticket","Suite temperature check","scheduled",{...base,unit:suite.id,asset:asset.id,vendor:company.id,assignee:vendor,
    starts_at:when(2),ends_at:when(2,19),category:"HVAC",priority:"Urgent",description:"Tenant reports poor airflow.",public_update:"Vendor visit confirmed.",internal_notes:"Synthetic internal note."});
  await add("second","ticket","Door closer replacement","awaiting_approval",{...base,unit:suite.id,estimate:"95",description:"Door fails to latch."});
  await add("otherRecord","ticket","Private suite work order","new",{customer:other.id,location:remote.id,unit:otherUnit.id,description:"Restricted request.",internal_notes:"Restricted synthetic detail."});
  await add("inspection","inspection","Quarterly common-area walk","planned",{location:site.id,unit:common.id,starts_at:when(1),checklist:"Check exits\nCheck air flow"});
  await add("plan","preventive","Lobby filter replacement","active",{location:site.id,unit:common.id,asset:asset.id,vendor:company.id,
    next_due:when(10).slice(0,10),interval_days:90,description:"Replace the lobby filter."});
}
if (definition.slug === "tour-booking") {
  const waiver = await add("waiver","waiver","Kayak participation waiver","active",{body:"Review launch instructions and wear the provided flotation device.",required:true});
  const activity = await add("activity","activity","Harbor kayak tour","active",{location:site.id,type:"Tour",amount:"45",public:true,waiver:waiver.id,
    terms:"Call the operator for weather-related changes."});
  const resource = await add("resource","resource","Single kayak inventory","active",{location:site.id,capacity:3,type:"Equipment"});
  const row = {...base,activity:activity.id,resources:[resource.id],capacity:1,amount:"45",description:"A guide meets you at the public launch.",
    meeting:"Arrive 15 minutes before departure.",public:true};
  await add("offer","departure","Evening Harbor Kayak","open",{...row,starts_at:when(4),ends_at:when(4,19)});
  await add("primary","departure","Weekend Harbor Kayak","open",{...row,capacity:3,starts_at:when(6),ends_at:when(6,19)});
  await add("spare","departure","Quiet Morning Kayak","open",{...row,starts_at:when(8),ends_at:when(8,19)});
  await add("tier","ticket_tier","Youth ticket","active",{activity:activity.id,amount:"35",public:true});
  await add("addon","addon","Dry bag","active",{activity:activity.id,amount:"5",public:true});
  await add("coupon","coupon","Local friends","active",{code:"LOCAL10",activity:activity.id,percent:10});
  await add("otherRecord","reservation","Other guest booking","pending",{customer:other.id,location:site.id,departure:ids.primary,quantity:1});
}
if (definition.slug === "studio-booking") {
  const room = await add("room","room","South Studio","active",{location:site.id,capacity:1,guest_capacity:12});
  const instructor = await add("instructor","instructor","Riley Chen","active",{location:site.id,assignee:owner,capacity:1,specialty:"Pilates"});
  const session = {location:site.id,room:room.id,instructor:instructor.id,type:"Class",level:"All levels",public:true};
  await add("offer","session","Evening Flow","open",{...session,starts_at:when(5),ends_at:when(5,18),capacity:1,amount:"20",description:"An all-levels studio class."});
  await add("primary","session","Weekend Mat Pilates","open",{...session,starts_at:when(6),ends_at:when(6,18),capacity:10,amount:"26"});
  await add("appointment","session","Private introduction","open",{...session,type:"Appointment",starts_at:when(8),ends_at:when(8,18),capacity:1,amount:"50"});
  await add("plan","plan","Foundations Membership","active",{location:site.id,amount:"50",period:"month",credits:5,
    description:"Five class credits with monthly billing.",notes:"Review the studio’s membership terms at checkout.",public:true});
  await add("pack","plan","Starter Class Pack","active",{location:site.id,amount:"50",period:"once",credits:3,duration:90,public:true});
  await add("otherRecord","enrollment","Existing Evening Flow enrollment","reserved",{customer:other.id,location:site.id,session:ids.offer,amount:"0"});
}
mkdirSync("artifacts",{recursive:true});
writeFileSync("artifacts/demo.json", JSON.stringify({ids,owner,vendor,staff,memberUser,otherUser,ownerEmail,vendorEmail,scopedEmail,
  guestEmail,otherEmail,password,unusedAt:when(12),unusedEnd:when(12,20)},null,2)+"\n");
console.log("Seeded " + definition.title + " with " + Object.keys(ids).length + " synthetic records and five local accounts.");
