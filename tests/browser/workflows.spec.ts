import { test, expect, type Page } from "@playwright/test";
import { readFileSync, mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { definition } from "../../lib/definition";
import type { AppRecord } from "../../lib/model";
import { localInput } from "../../lib/validation";

const fixture = JSON.parse(readFileSync("artifacts/demo.json","utf8")) as {
  ids:Record<string,string>;owner:string;vendor:string;ownerEmail:string;vendorEmail:string;guestEmail:string;
  otherEmail:string;scopedEmail:string;password:string;unusedAt:string;unusedEnd:string;
};
const zone = "America/Los_Angeles";
const dialog = (page:Page) => page.getByRole("dialog");
const uniqueEmail = (prefix:string) => prefix+"-"+randomUUID().slice(0,8)+"@example.test";

const testWithGuest = test.extend<{guest:Page}>({
  guest: async ({browser,baseURL},runWithGuest) => {
    const page = await browser.newPage({baseURL,viewport:{width:1360,height:940}});
    try { await runWithGuest(page); }
    finally { await page.close(); }
  },
});

async function signIn(page:Page,email=fixture.ownerEmail) {
  await page.goto("/sign-in");
  await page.getByLabel("Email",{exact:true}).fill(email);
  await page.getByLabel("Password",{exact:true}).fill(fixture.password);
  await page.getByRole("button",{name:"Sign in",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Overview",exact:true})).toBeVisible({timeout:30000});
}
async function contact(page:Page,name:string,email:string) {
  await page.getByLabel("Name",{exact:true}).fill(name);
  await page.getByLabel("Email",{exact:true}).fill(email);
}
async function save(page:Page,button:string) {
  const request = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/record" &&
    response.request().method() === "POST");
  await dialog(page).getByRole("button",{name:button,exact:true}).click();
  const response = await request;
  expect(response.ok(),await response.text()).toBeTruthy();
  return await response.json() as AppRecord;
}
async function chooseRow(page:Page,type:string,title:string) {
  await page.getByTestId("nav-"+type).click();
  await page.locator(".table-record").filter({hasText:title}).click();
  await expect(dialog(page).getByRole("heading",{name:title,exact:true})).toBeVisible();
}
async function openLink(page:Page) {
  await dialog(page).getByRole("button",{name:"Customer tools",exact:true}).click();
  await dialog(page).getByRole("button",{name:"Create customer link",exact:true}).click();
  await expect(dialog(page).getByRole("link",{name:"Open customer link"})).toBeVisible();
  return await dialog(page).getByLabel("Customer link",{exact:true}).inputValue();
}
async function accept(page:Page,button:string) {
  await page.getByRole("button",{name:button,exact:true}).click();
  await page.getByLabel("Full name",{exact:true}).fill("Avery Test Guest");
  await page.getByLabel("I agree to the terms shown above.").check();
  await page.getByRole("button",{name:"Confirm acceptance",exact:true}).click();
  await expect(page.getByText("Accepted by Avery Test Guest.")).toBeVisible();
}
async function pay(page:Page,button:RegExp) {
  await page.getByRole("button",{name:button}).click();
  await expect(page.getByRole("heading",{name:"Local test checkout"})).toBeVisible();
  await page.getByRole("button",{name:"Complete test payment",exact:true}).click();
  await expect(page.getByText("Test payment recorded. No money was collected.")).toBeVisible();
}
function timeFields(page:Page) {
  return Promise.all([
    dialog(page).getByLabel("Starts at",{exact:true}).fill(localInput(fixture.unusedAt,zone)),
    dialog(page).getByLabel("Ends at",{exact:true}).fill(localInput(fixture.unusedEnd,zone)),
  ]);
}

test("operator workspace and public flow render on desktop and mobile",async ({page}) => {
  mkdirSync("artifacts",{recursive:true});
  const consoleErrors:string[]=[];
  page.on("pageerror",(error)=>consoleErrors.push(error.message));
  await page.goto("/");
  await expect(page.getByRole("heading",{name:definition.headline})).toBeVisible();
  await signIn(page);
  await expect(page.getByRole("navigation",{name:"Workspace navigation"})).toBeVisible();
  await page.screenshot({path:"artifacts/desktop-workspace.png",fullPage:true});
  await page.setViewportSize({width:390,height:844});
  await expect(page.getByRole("button",{name:"Open navigation"})).toBeVisible();
  await page.getByRole("button",{name:"Open navigation"}).click();
  await expect(page.getByRole("navigation",{name:"Workspace navigation"})).toBeVisible();
  await page.getByRole("navigation",{name:"Workspace navigation"}).getByRole("button",{name:"Overview",exact:true}).click();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.screenshot({path:"artifacts/mobile-workspace.png",fullPage:true});
  await page.goto("/request");
  await expect(page.getByRole("heading",{name:definition.intake[0].label,exact:true})).toBeVisible();
  if (definition.intake[0] && "catalog" in definition.intake[0]) {
    await expect(page.getByText("Loading availability…")).toHaveCount(0,{timeout:30000});
  }
  await page.screenshot({path:"artifacts/mobile-request.png",fullPage:true});
  expect(consoleErrors).toEqual([]);
});

test("basic CSV preview, repeatable imports, and export through operator API",async ({page}) => {
  await signIn(page);
  const csv = 'import_key,title,email,notes\nfixture_csv,"Import QA Contact",import-qa@example.test,"Test, with punctuation"';
  const preview = await page.request.post("/api/import",{data:{kind:"customer",csv,preview:true}});
  expect(preview.ok(),await preview.text()).toBeTruthy();
  const rows = await preview.json();
  expect(["ready","already imported"]).toContain(rows[0].status);
  await page.request.post("/api/import",{data:{kind:"customer",csv,preview:false}});
  const repeated = await page.request.post("/api/import",{data:{kind:"customer",csv,preview:false}});
  expect((await repeated.json())[0].status).toBe("already imported");
  const result = await page.request.get("/api/export?kind=customer");
  expect(result.ok()).toBeTruthy();
  expect(await result.text()).toContain("Import QA Contact");
});

testWithGuest("category workflow from public form to a persisted outcome",async ({page,guest}) => {
  const email = uniqueEmail("public");
  const slug:string = definition.slug;
  if (slug === "venue-booking") {
    await guest.goto("/request?mode=inquiry");
    await contact(guest,"Avery Event",email);
    await guest.getByLabel("Starts at",{exact:true}).fill(localInput(fixture.unusedAt,zone));
    await guest.getByLabel("Ends at",{exact:true}).fill(localInput(fixture.unusedEnd,zone));
    await guest.getByLabel("Occasion",{exact:true}).fill("Team appreciation");
    await guest.getByRole("button",{name:"Send inquiry",exact:true}).click();
    await expect(guest).toHaveURL(/\/portal\//);
    await expect(guest.getByRole("heading",{name:"Inquiry from Avery Event"})).toBeVisible();

    await signIn(page);
    await chooseRow(page,"inquiry","Inquiry from Avery Event");
    await dialog(page).getByRole("button",{name:"Create event from inquiry",exact:false}).click();
    await dialog(page).getByLabel("Name",{exact:true}).fill("Avery private dinner");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("proposed");
    await dialog(page).getByLabel("Garden Room",{exact:true}).check();
    await dialog(page).getByLabel("Total",{exact:true}).fill("1600");
    await dialog(page).getByLabel("Deposit",{exact:true}).fill("350");
    await dialog(page).getByLabel("Proposal and contract terms",{exact:true}).fill("Please confirm the date and deposit.");
    const event = await save(page,"Create event");
    await guest.goto(await openLink(page));
    await accept(guest,"Accept proposal");
    await pay(guest,/^Pay deposit/);
    await page.goto("/workspace?record="+event.id);
    await expect(dialog(page).getByLabel("Status",{exact:true})).toHaveValue("accepted");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("confirmed");
    const outcome = await save(page,"Save changes");
    expect(outcome.status).toBe("confirmed");
    expect(outcome.data.paid_cents).toBe(35000);
    await page.goto("/workspace/print?id="+event.id);
    await expect(page.getByRole("heading",{name:"Avery private dinner"})).toBeVisible();
    await expect(page.getByText(/Banquet event order/)).toBeVisible();
    return;
  }
  if (slug === "home-service-ops") {
    await guest.goto("/request?mode=request");
    await contact(guest,"Avery Home",email);
    await guest.getByLabel("Service address",{exact:true}).fill("77 Demo Service Lane");
    await guest.getByLabel("What needs to be done",{exact:true}).fill("Inspect the filter and thermostat.");
    await guest.getByRole("button",{name:"Send request",exact:true}).click();
    await expect(guest).toHaveURL(/\/portal\//);
    await signIn(page);
    await chooseRow(page,"request","Service request from Avery Home");
    await dialog(page).getByRole("button",{name:"Draft an estimate",exact:true}).click();
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("sent");
    await dialog(page).getByLabel("Service",{exact:true}).selectOption({label:"Seasonal tune-up"});
    await dialog(page).getByLabel("Total",{exact:true}).fill("140");
    const estimate = await save(page,"Create estimate");
    await guest.goto(await openLink(page));
    await accept(guest,"Accept estimate");
    await guest.screenshot({path:"artifacts/accepted-estimate.png",animations:"disabled",fullPage:true});
    await page.goto("/workspace?record="+estimate.id);
    await dialog(page).getByRole("button",{name:"Schedule a job",exact:true}).click();
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("scheduled");
    await dialog(page).getByLabel("Riley Chen",{exact:true}).check();
    await timeFields(page);
    const job = await save(page,"Create job");
    await expect(dialog(page).getByRole("heading",{name:job.title,exact:true})).toBeVisible();
    await page.screenshot({path:"artifacts/scheduled-job.png",animations:"disabled",fullPage:true});
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("completed");
    await dialog(page).getByLabel("Work performed",{exact:true}).fill("Replaced filter and verified thermostat.");
    await dialog(page).getByRole("button",{name:"Save changes",exact:true}).click();
    await expect(dialog(page).getByRole("alert")).toHaveText("Complete every required service step before finishing this job.");
    const checklist = dialog(page).getByRole("group",{name:"Required service steps"});
    await checklist.getByRole("checkbox",{name:"Inspect thermostat"}).check();
    await checklist.getByRole("checkbox",{name:"Replace filter"}).check();
    await checklist.getByRole("checkbox",{name:"Verify system operation"}).check();
    const completed = await save(page,"Save changes");
    expect(completed.data.checked_steps).toEqual(["0","1","2"]);
    await expect(checklist.getByText("3 of 3 complete")).toBeVisible();
    await page.screenshot({path:"artifacts/completed-service-checklist.png",animations:"disabled",fullPage:true});
    await dialog(page).getByRole("button",{name:"Create invoice",exact:true}).click();
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("open");
    const invoice = await save(page,"Create invoice");
    expect(invoice.parent_id).toBe(job.id);
    await guest.goto(await openLink(page));
    await pay(guest,/^Pay invoice/);
    await expect(guest.getByRole("main").getByText("Paid",{exact:true}).first()).toBeVisible();
    await guest.screenshot({path:"artifacts/paid-invoice.png",animations:"disabled",fullPage:true});
    return;
  }
  if (slug === "tenant-maintenance") {
    await guest.goto("/request");
    await guest.getByRole("radio",{name:/Suite 204/}).check();
    await contact(guest,"Avery Tenant",email);
    await guest.getByLabel("What needs attention",{exact:true}).fill("The door won’t latch.");
    await guest.getByLabel("Photo (optional)",{exact:true}).setInputFiles("public/cyber-genie.png");
    await guest.getByRole("button",{name:"Submit maintenance request",exact:true}).click();
    await expect(guest).toHaveURL(/\/portal\//);
    const portal = guest.url();
    const title = "Maintenance request · Suite 204 · Executive office";
    await signIn(page);
    await chooseRow(page,"ticket",title);
    await dialog(page).getByRole("button",{name:"Activity",exact:true}).click();
    await expect(dialog(page).getByRole("link",{name:"cyber-genie.png"})).toBeVisible();
    await dialog(page).getByRole("button",{name:"Details",exact:true}).click();
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("triaged");
    await save(page,"Save changes");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("awaiting_approval");
    await dialog(page).getByLabel("Requested approval amount",{exact:true}).fill("95");
    await save(page,"Save changes");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("approved");
    await save(page,"Save changes");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("scheduled");
    await dialog(page).getByLabel("Assigned team member",{exact:true}).selectOption({label:"Sam Rivera"});
    await timeFields(page);
    const ticket = await save(page,"Save changes");
    const vendorContext = await page.context().browser()!.newContext({baseURL:process.env.APP_URL});
    const vendor = await vendorContext.newPage();
    try {
      await signIn(vendor,fixture.vendorEmail);
      const denied = await vendor.request.get("/api/record?id="+fixture.ids.otherRecord);
      expect(denied.status()).toBe(404);
      await vendor.goto("/workspace?record="+ticket.id);
      await dialog(vendor).getByLabel("Status",{exact:true}).selectOption("completed");
      await dialog(vendor).getByLabel("Work completed",{exact:true}).fill("Door closer adjusted.");
      const done = await save(vendor,"Save changes");
      expect(done.data.internal_notes).toBeUndefined();
    } finally { await vendorContext.close(); }
    await guest.goto(portal);
    await expect(guest.getByText("Door closer adjusted.",{exact:true})).toBeVisible();
    return;
  }
  if (slug === "tour-booking") {
    await guest.goto("/request");
    await guest.getByRole("radio",{name:/Evening Harbor Kayak/}).check();
    await contact(guest,"Avery Kayaker",email);
    await guest.getByRole("button",{name:"Reserve places",exact:true}).click();
    await expect(guest).toHaveURL(/\/portal\//);
    await guest.getByRole("button",{name:"Sign waiver",exact:true}).click();
    await guest.getByLabel("Full name",{exact:true}).fill("Avery Kayaker");
    await guest.getByLabel("I agree to the terms shown above.").check();
    await guest.getByRole("button",{name:"Submit signed waiver",exact:true}).click();
    await expect(guest.getByText("Waiver recorded.",{exact:true})).toBeVisible();
    await pay(guest,/^Pay for booking/);
    const unavailable = await guest.request.post("/api/intake",{data:{requestId:randomUUID(),mode:"reservation",
      offer:fixture.ids.offer, name:"Competing guest",email:uniqueEmail("competition"),data:{quantity:1}}});
    expect(unavailable.status()).toBe(409);
    expect((await unavailable.json()).code).toBe("CAPACITY");
    await signIn(page);
    await chooseRow(page,"reservation","Booking · Evening Harbor Kayak");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("checked_in");
    const booking = await save(page,"Save changes");
    expect(booking.status).toBe("checked_in");
    await page.goto("/workspace/print?id="+fixture.ids.offer);
    await expect(page.getByRole("heading",{name:"Guest manifest"})).toBeVisible();
    await expect(page.getByText("Signed",{exact:true})).toBeVisible();
    return;
  }
  if (slug === "studio-booking") {
    await guest.goto("/request?mode=plan");
    await guest.getByRole("radio",{name:/Foundations Membership/}).check();
    await contact(guest,"Avery Member",email);
    await guest.getByRole("button",{name:"Choose this plan",exact:true}).click();
    await expect(guest).toHaveURL(/\/portal\//);
    await pay(guest,/^Buy membership or pack/);
    await guest.getByRole("link",{name:"Book with this pass",exact:true}).click();
    await guest.getByRole("radio",{name:/Evening Flow/}).check();
    await contact(guest,"Avery Member",email);
    await guest.getByRole("button",{name:"Request a spot",exact:true}).click();
    await expect(guest.getByText(/on the waitlist/)).toBeVisible();
    await signIn(page);
    await chooseRow(page,"enrollment","Existing Evening Flow enrollment");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("cancelled");
    await save(page,"Save changes");
    await dialog(page).getByRole("button",{name:"Close record",exact:true}).click();
    await chooseRow(page,"enrollment","Enrollment · Evening Flow");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("reserved");
    const reserved = await save(page,"Save changes");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("checked_in");
    await save(page,"Save changes");
    await page.goto("/workspace?record="+reserved.data.pass);
    await expect(dialog(page).getByText(/1 class credits used.*4 remaining/)).toBeVisible();
    return;
  }
  throw new Error("Unknown application workflow");
});

test("signed webhook boundary and local outbox reject unauthorized calls",async ({page}) => {
  const badPayment = await page.request.post("/api/webhooks/stripe",{data:{id:"fixture"}});
  expect(badPayment.status()).toBe(400);
  const badText = await page.request.post("/api/webhooks/twilio/sms",{form:{MessageSid:"fixture"}});
  expect(badText.status()).toBe(400);
  expect((await page.request.get("/api/cron")).status()).toBe(401);
  await signIn(page);
  const processed = await page.request.post("/api/outbox/run",{data:{}});
  expect(processed.ok(),await processed.text()).toBeTruthy();
  expect((await processed.json()).claimed).toBeGreaterThan(0);
});


test("dispatch board shows scheduled visits by technician",async ({page}) => {
  await signIn(page);
  await page.getByRole("button",{name:"Dispatch board",exact:true}).click();
  const starts=await page.request.get("/api/workspace").then(response=>response.json()).then(({records})=>
    (records as AppRecord[]).find(row=>row.id===fixture.ids.primary)?.starts_at);
  expect(starts).toBeTruthy();
  await page.getByLabel("Dispatch date").fill(localInput(String(starts),zone).slice(0,10));
  await expect(page.getByRole("heading",{name:"Riley Chen",exact:true})).toBeVisible();
  await expect(page.getByRole("button",{name:/Filter and thermostat service/}).first()).toBeVisible();
  await page.screenshot({path:"artifacts/dispatch-board.png",fullPage:true});
});

test("staff can run and export an operational report",async ({page})=>{
  await signIn(page);
  await page.getByRole("navigation",{name:"Workspace navigation"}).getByRole("button",{name:"Reports",exact:true}).click();
  const start=new Date(Date.now()-86400000).toISOString().slice(0,10);
  const through=new Date(Date.now()+30*86400000).toISOString().slice(0,10);
  await page.getByLabel("From",{exact:true}).fill(start);
  await page.getByLabel("Through",{exact:true}).fill(through);
  const response=page.waitForResponse(row=>new URL(row.url()).pathname==="/api/business-report");
  await page.getByRole("button",{name:"Run report",exact:true}).click();
  const result=await response;
  expect(result.ok(),await result.text()).toBeTruthy();
  const report=await result.json() as {metrics:{label:string;value:number}[]};
  expect(report.metrics.length).toBeGreaterThan(1);
  await expect(page.getByText(report.metrics[0].label,{exact:true})).toBeVisible();
  const download=page.waitForEvent("download");
  await page.getByRole("button",{name:"Download CSV",exact:true}).click();
  expect((await download).suggestedFilename()).toBe("business-report.csv");
  await page.screenshot({path:"artifacts/operations-report.png",animations:"disabled",fullPage:true});
});

testWithGuest("overpayment is allocated once and the recipient opens the original issued document",async ({page,guest})=>{
  await signIn(page);
  async function bill(title:string) {
    const response=await page.request.post("/api/record",{data:{kind:"invoice",title,status:"open",
      data:{customer:fixture.ids.member,location:fixture.ids.site,job:fixture.ids.primary,amount:"100"}}});
    expect(response.ok(),await response.text()).toBeTruthy();
    return await response.json() as AppRecord;
  }
  const source=await bill("Synthetic check invoice");
  const target=await bill("Synthetic credit invoice");
  const receipt=await page.request.post("/api/payments/offline",{data:{id:source.id,request:randomUUID(),amount:"130",
    tender:"check",received:new Date().toISOString().slice(0,10),reference:"Synthetic overpayment"}});
  expect(receipt.ok(),await receipt.text()).toBeTruthy();
  await page.goto("/workspace?record="+target.id);
  await dialog(page).getByRole("button",{name:"Customer tools",exact:true}).click();
  await expect(dialog(page).getByRole("button",{name:"Apply credit",exact:true})).toBeVisible();
  await page.screenshot({path:"artifacts/customer-credit.png",animations:"disabled",fullPage:true});
  const available=await page.request.get("/api/invoice/credit?id="+target.id);
  const {credits}=await available.json();
  expect(credits[0].available).toBe(3000);
  const body={id:target.id,request:randomUUID(),reference:credits[0].id,action:"apply",amount:"30"};
  for(let run=0;run<2;run++){
    const result=await page.request.post("/api/invoice/credit",{data:body});
    expect(result.ok(),await result.text()).toBeTruthy();
    expect((await result.json()).data.paid_cents).toBe(3000);
  }
  const queue=await page.request.post("/api/message",{data:{id:target.id,channel:"email",subject:"Synthetic invoice email",
    body:"Below is a synthetic invoice for the original work.",link:true}});
  expect(queue.ok(),await queue.text()).toBeTruthy();
  const activity=await page.request.get("/api/record?id="+target.id);
  const message=(await activity.json()).messages.find((item:{subject:string})=>item.subject==="Synthetic invoice email");
  const data=(await (await page.request.get("/api/workspace")).json()).records as AppRecord[];
  const row=data.find(item=>item.id===target.id)!;
  const edit=await page.request.post("/api/record",{data:{id:target.id,kind:"invoice",title:"Renamed credit invoice",version:row.version}});
  expect(edit.ok(),await edit.text()).toBeTruthy();
  const snapshot=await page.request.get("/api/documents/snapshot?id="+target.id+"&message="+message.id);
  expect(snapshot.ok(),await snapshot.text()).toBeTruthy();
  expect((await snapshot.json()).records[0].title).toBe(target.title);
  const [live,issued]=(String(message.body).match(/https?:\/\/\S+/g)??[]).map(url=>new URL(url).pathname);
  expect(live).toMatch(/^\/portal\//);
  expect(issued).toMatch(/^\/issued\//);
  await guest.goto(issued);
  await expect(guest.getByRole("heading",{name:/Synthetic credit invoice/})).toBeVisible();
  await expect(guest.getByText("Document as issued")).toBeVisible();
  await expect(guest.getByRole("link",{name:"Workspace"})).toHaveCount(0);
  await guest.screenshot({path:"artifacts/issued-document.png",animations:"disabled",fullPage:true});
  await guest.goto(live);
  await expect(guest.getByRole("heading",{name:/Renamed credit invoice/})).toBeVisible();
  const invalid=await guest.goto("/issued/"+"a".repeat(43));
  expect(invalid?.status()).toBe(404);
  const reverse=await page.request.post("/api/invoice/credit",{data:{id:target.id,request:randomUUID(),reference:body.request,
    action:"reverse",reason:"Correct synthetic allocation"}});
  expect(reverse.ok(),await reverse.text()).toBeTruthy();
  expect((await reverse.json()).data.paid_cents).toBe(0);
});

test("visit addresses are reusable and a timer stop is safe to repeat",async ({page})=>{
  await signIn(page);
  const rows=(await (await page.request.get("/api/workspace")).json()).records as AppRecord[];
  const job=rows.find(row=>row.id===fixture.ids.primary)!;
  const link={id:job.id,version:job.version};
  const attached=await page.request.post("/api/jobs/site",{data:link});
  expect(attached.ok(),await attached.text()).toBeTruthy();
  const assigned=await attached.json() as AppRecord;
  expect(assigned.data.site).toBeTruthy();
  expect(assigned.data.address).toBe(job.data.address);
  const replay=await page.request.post("/api/jobs/site",{data:link});
  expect(replay.ok(),await replay.text()).toBeTruthy();
  expect((await replay.json()).data.site).toBe(assigned.data.site);
  const timer={id:job.id,request:randomUUID(),action:"start"};
  const started=await page.request.post("/api/jobs/clock",{data:timer});
  expect(started.ok(),await started.text()).toBeTruthy();
  const request={...timer,action:"stop"};
  const [one,two]=await Promise.all([1,2].map(()=>page.request.post("/api/jobs/clock",{data:request})));
  expect(one.ok(),await one.text()).toBeTruthy();
  expect(two.ok(),await two.text()).toBeTruthy();
  expect((await one.json()).ended_at).toBe((await two.json()).ended_at);
  await page.getByRole("navigation",{name:"Workspace navigation"}).getByRole("button",{name:"Today",exact:true}).click();
  const first=page.locator(".today-grid h2").first();
  await expect(first).toHaveText("Visits today");
  await page.getByRole("button",{name:"Move Technician load earlier",exact:true}).click();
  await expect(first).toHaveText("Technician load");
  await page.reload();
  await page.getByRole("navigation",{name:"Workspace navigation"}).getByRole("button",{name:"Today",exact:true}).click();
  await expect(first).toHaveText("Technician load");
  await page.screenshot({path:"artifacts/today-board.png",animations:"disabled",fullPage:true});
});

testWithGuest("field staff see only assigned work and redacted site history, and can use materials and tasks",async ({page,guest})=>{
  const { admin,must }=await import("../../lib/database");
  if(!["127.0.0.1","localhost"].includes(new URL(process.env.NEXT_PUBLIC_SUPABASE_URL??"").hostname))
    throw new Error("This role test requires disposable local Supabase.");
  const db=admin();
  const email=uniqueEmail("technician");
  const user=await db.auth.admin.createUser({email,password:fixture.password,email_confirm:true});
  expect(user.error).toBeNull();
  const actor=user.data.user!.id;
  const profile=await db.from("app_profiles").insert({id:actor,role:"technician",name:"Taylor Mobile",location_id:fixture.ids.site});
  expect(profile.error).toBeNull();
  await signIn(page);
  const records=(await (await page.request.get("/api/workspace")).json()).records as AppRecord[];
  const job=records.find(row=>row.id===fixture.ids.primary)!;
  const slotResponse=await page.request.post("/api/record",{data:{kind:"technician",title:"Taylor Mobile slot",status:"active",
    data:{assignee:actor,location:fixture.ids.site,capacity:1}}});
  expect(slotResponse.ok(),await slotResponse.text()).toBeTruthy();
  const slot=await slotResponse.json() as AppRecord;
  const assigned=await page.request.post("/api/record",{data:{id:job.id,kind:job.kind,title:job.title,version:job.version,
    data:{assignee:actor,technicians:[slot.id]}}});
  expect(assigned.ok(),await assigned.text()).toBeTruthy();
  const details=await assigned.json() as AppRecord;
  const getHistory=()=>page.request.get("/api/jobs/history?id="+job.id).then(response=>response.json());
  const before=(await getHistory()).summary;
  const priorId=randomUUID();
  const priorInvoice=randomUUID();
  const otherJob=randomUUID();
  const part=randomUUID();
  const required=randomUUID();
  const timestamp="2020-02-01T18:00:00Z";
  const shared={customer_id:job.customer_id,location_id:job.location_id,created_at:timestamp};
  const serviceAccess={site:details.data.site??null,address:details.data.address};
  must(await db.from("app_records").insert([
    {...shared,id:priorId,kind:"job",title:"Historical work office name",status:"completed",assignee_id:fixture.owner,starts_at:timestamp,
      data:{...serviceAccess,service:fixture.ids.offer,completion:"Checked the furnace at this site.",notes:"Internal dispatch note"}},
    {...shared,id:otherJob,kind:"job",title:"Historical job at another site",status:"completed",assignee_id:fixture.owner,starts_at:timestamp,
      data:{address:"Different historical address",completion:"Other site service detail",service:fixture.ids.offer}},
    {...shared,id:priorInvoice,kind:"invoice",title:"Historical invoice",status:"paid",amount_cents:40000,data:{}},
    {id:part,kind:"part",title:"Field air filter",status:"active",location_id:job.location_id,data:{on_hand:1,cost:1200}},
    {id:required,kind:"job_task",title:"Verify filter size",status:"open",parent_id:job.id,location_id:job.location_id,
      data:{job:job.id,location:job.location_id,required_step:true}},
  ],{defaultToNull:false}));
  must(await db.from("app_payments").insert({record_id:priorInvoice,purpose:"invoice",status:"paid",amount:5000,
    refunded:1500,currency:"usd",paid_at:timestamp}));
  await page.goto("/workspace?record="+job.id);
  const historyHeading=dialog(page).getByRole("heading",{name:"Customer work and payment history"});
  const officeHistory=historyHeading.locator("..");
  await expect(officeHistory.getByText("Lifetime invoiced")).toBeVisible();
  await expect(officeHistory.getByText("Historical invoice").first()).toBeVisible();
  await officeHistory.scrollIntoViewIfNeeded();
  await page.screenshot({path:"artifacts/customer-job-history.png",animations:"disabled",fullPage:true});
  await guest.setViewportSize({width:390,height:844});
  await signIn(guest,email);
  const scoped=(await (await guest.request.get("/api/workspace")).json()).records as AppRecord[];
  expect(scoped.map(row=>row.id)).toEqual([job.id]);
  expect(scoped[0]).toMatchObject({amount_cents:0,customer_id:null});
  const assignedDetails=await guest.request.get("/api/record?id="+job.id);
  expect(assignedDetails.ok(),await assignedDetails.text()).toBeTruthy();
  expect((await assignedDetails.json()).record).toBeUndefined();
  const denied=await guest.request.get("/api/record?id="+fixture.ids.otherRecord);
  expect(denied.status()).toBe(404);
  expect((await guest.request.post("/api/share",{data:{id:job.id}})).status()).toBe(403);
  expect((await guest.request.post("/api/record",{data:{id:fixture.ids.otherRecord,kind:"job",title:"Sample",version:1,status:"completed"}})).status()).toBe(404);
  const redacted=await guest.request.get("/api/jobs/history?id="+job.id);
  expect(redacted.ok(),await redacted.text()).toBeTruthy();
  const history=await redacted.json();
  expect(history.summary).toBeUndefined();
  expect(history.rows).toEqual([expect.objectContaining({title:"Seasonal tune-up",id:null,completion:"Checked the furnace at this site."})]);
  expect(JSON.stringify(history)).not.toMatch(/Internal dispatch note|Historical invoice|Other site service detail/);
  expect((await guest.request.get("/api/jobs/history-record?id="+priorId)).status()).toBe(404);
  expect((await guest.request.get("/api/jobs/hours?from=2020-02-01&through=2020-02-01")).status()).toBe(403);
  await guest.goto("/workspace?record="+job.id);
  await expect(dialog(guest).getByRole("heading",{name:job.title})).toBeVisible();
  await expect(dialog(guest).getByRole("heading",{name:"Labor and materials"})).toBeVisible();
  const visibleWork=()=>guest.request.get("/api/jobs/work?id="+job.id).then(response=>response.json());
  const issue={id:job.id,part,quantity:1,action:"issue"};
  const usage=await Promise.all([randomUUID(),randomUUID()].map(request=>guest.request.post("/api/jobs/material",{data:{...issue,request}})));
  expect(usage.filter(response=>response.ok())).toHaveLength(1);
  const stock=await visibleWork();
  expect(stock.inventory).toEqual([{id:part,title:"Field air filter",stock:0}]);
  expect(stock.parts).toHaveLength(1);
  expect(stock.parts[0].unit_cost).toBeUndefined();
  const returned=await guest.request.post("/api/jobs/material",{data:{id:job.id,request:stock.parts[0].id,action:"reverse",note:"Unused filter"}});
  expect(returned.ok(),await returned.text()).toBeTruthy();
  expect((await visibleWork()).inventory[0].stock).toBe(1);
  expect((await guest.request.post("/api/jobs/material",{data:{...issue,id:otherJob,request:randomUUID()}})).status()).toBe(404);
  expect((await guest.request.post("/api/jobs/tasks",{data:{id:otherJob,action:"add",request:randomUUID(),title:"Out of scope"}})).status()).toBe(404);
  const requiredStep=(await visibleWork()).tasks.find((task:{id:string})=>task.id===required);
  expect(requiredStep.required).toBe(true);
  const requiredDone=await guest.request.post("/api/jobs/tasks",{data:{id:job.id,action:"progress",task:required,
    status:"done",version:requiredStep.version}});
  expect(requiredDone.ok(),await requiredDone.text()).toBeTruthy();
  await guest.reload();
  await dialog(guest).getByLabel("New task").fill("Photograph the filter label");
  await dialog(guest).getByRole("button",{name:"Add job task"}).click();
  const newTask=dialog(guest).getByLabel("Status for Photograph the filter label");
  await expect(newTask).toHaveValue("open");
  const progress=guest.waitForResponse(response=>new URL(response.url()).pathname==="/api/jobs/tasks"&&response.request().method()==="POST");
  await newTask.selectOption("in_progress");
  expect((await progress).ok()).toBeTruthy();
  await expect(newTask).toHaveValue("in_progress");
  const tasks=(await visibleWork()).tasks;
  expect(tasks).toEqual(expect.arrayContaining([expect.objectContaining({title:"Photograph the filter label",
    required:false,status:"in_progress"})]));
  await dialog(guest).getByRole("heading",{name:"Labor and materials"}).scrollIntoViewIfNeeded();
  await dialog(guest).getByText("Recorded · Returned",{exact:true}).scrollIntoViewIfNeeded();
  await dialog(guest).screenshot({path:"artifacts/field-job-materials.png",animations:"disabled"});
  await newTask.scrollIntoViewIfNeeded();
  await dialog(guest).screenshot({path:"artifacts/field-job-tasks.png",animations:"disabled"});
  const done=await guest.request.post("/api/record",{data:{id:job.id,version:scoped[0].version,kind:"job",title:job.title,status:"in_progress",
    data:{completion:"Synthetic technician check on a mobile job."}}});
  expect(done.ok(),await done.text()).toBeTruthy();
  await guest.screenshot({path:"artifacts/technician-mobile.png",animations:"disabled",fullPage:true});

  const filler="Synthetic workspace page "+randomUUID();
  try {
    must(await db.from("app_records").insert(Array.from({length:1001},()=>({kind:"project",status:"archived",title:filler}))));
    const recent=(await (await page.request.get("/api/workspace")).json()).records as AppRecord[];
    expect(recent.some(row=>row.id===priorId||row.id===priorInvoice)).toBe(false);
    const all=await getHistory();
    expect(all.summary).toEqual({visits:before.visits+2,invoiced:before.invoiced+40000,
      received:before.received+5000,refunded:before.refunded+1500});
    expect(all.rows).toEqual(expect.arrayContaining([expect.objectContaining({id:priorInvoice,type:"Receipt",amount:5000,refunded:1500})]));
  } finally {
    must(await db.from("app_records").delete().eq("title",filler).eq("kind","project"));
  }
});

test("staff correct job and standalone hours and export the selected pay period",async ({page})=>{
  await signIn(page);
  const manual=await page.request.post("/api/jobs/clock",{data:{id:fixture.ids.primary,action:"manual",person:fixture.owner,
    request:randomUUID(),start:"2020-02-04T07:30:00Z",end:"2020-02-04T09:00:00Z",note:"Historical service work"}});
  expect(manual.ok(),await manual.text()).toBeTruthy();
  const entry=await manual.json();
  const correction={action:"correct",entry:entry.id,version:entry.version,request:randomUUID(),
    start:"2020-02-04T07:30:00Z",end:"2020-02-04T09:30:00Z",reason:"Verified finish time"};
  for(let retry=0;retry<2;retry++){
    const saved=await page.request.post("/api/jobs/hours",{data:correction});
    expect(saved.ok(),await saved.text()).toBeTruthy();
    expect((await saved.json()).version).toBe(entry.version+1);
  }
  const stale=await page.request.post("/api/jobs/hours",{data:{...correction,request:randomUUID()}});
  expect(stale.status()).toBe(409);
  const add={action:"add",worker:fixture.owner,location:fixture.ids.site,reason:"Equipment preparation",request:randomUUID(),
    start:"2020-02-04T19:00:00Z",end:"2020-02-04T20:00:00Z"};
  const standalone=await page.request.post("/api/jobs/hours",{data:add});
  expect(standalone.ok(),await standalone.text()).toBeTruthy();
  const overlap=await page.request.post("/api/jobs/hours",{data:{...add,request:randomUUID(),start:"2020-02-04T19:30:00Z"}});
  expect(overlap.ok()).toBeFalsy();
  expect(await overlap.text()).toContain("overlap");
  await page.getByRole("button",{name:"Work hours",exact:true}).click();
  await page.getByLabel("From",{exact:true}).fill("2020-02-04");
  await page.getByLabel("Through",{exact:true}).fill("2020-02-04");
  await page.getByRole("combobox",{name:"Worker",exact:true}).selectOption(fixture.owner);
  await page.getByRole("button",{name:"Run hours report"}).click();
  await expect(page.getByRole("heading",{name:"2.5 hours in the selected period"})).toBeVisible();
  await expect(page.getByText("Verified finish time · Corrections: 1")).toBeVisible();
  await page.screenshot({path:"artifacts/work-hours.png",animations:"disabled",fullPage:true});
  const download=await page.getByRole("link",{name:"Download payroll CSV"}).getAttribute("href");
  const csv=await page.request.get(download!);
  expect(csv.ok(),await csv.text()).toBeTruthy();
  const contents=await csv.text();
  expect(contents).toContain('"5400","1.5000","Verified finish time","1"');
  expect(contents).toContain('"9000","2.5000"');
});

test("configured workflow labels apply badge colors and ordering without changing status keys",async ({page})=>{
  await signIn(page);
  for(const [stage,title,color,order] of [
    ["in_progress","On site","Red",1],["scheduled","Visit scheduled","Amber",2],
  ]){
    const label=await page.request.post("/api/record",{data:{kind:"status_label",title,status:"active",
      data:{target:"job",stage,badge_color:color,display_order:order}}});
    expect(label.ok(),await label.text()).toBeTruthy();
  }
  await page.reload();
  await page.getByTestId("nav-job").click();
  const {records}=await (await page.request.get("/api/workspace")).json() as {records:AppRecord[]};
  const status=records.find(record=>record.id===fixture.ids.primary)!.status;
  const field=status==="in_progress";
  const filters=page.getByLabel("Filter by status");
  await expect(filters.locator("option").nth(1)).toHaveText("On site");
  await expect(filters.locator("option").nth(2)).toHaveText("Visit scheduled");
  const row=page.getByRole("row",{name:/Filter and thermostat service/});
  await expect(row.locator(field?".alert":".warm")).toHaveText(field?"On site":"Visit scheduled");
  await page.screenshot({path:"artifacts/workflow-labels.png",animations:"disabled",fullPage:true});
  await row.getByRole("button",{name:/^Filter and thermostat service/}).click();
  await expect(dialog(page).getByLabel("Status",{exact:true})).toHaveValue(status);
});

testWithGuest("archiving shared configuration respects dependencies and restores safely",async ({page,guest})=>{
  await signIn(page);
  async function put(draft:Record<string,unknown>) {
    const response=await page.request.post("/api/record",{data:draft});
    expect(response.ok(),await response.text()).toBeTruthy();
    return await response.json() as AppRecord;
  }
  const service=await put({kind:"service",title:"Heat pump survey",status:"active",data:{location:fixture.ids.site,public:true}});
  const request=await put({kind:"request",title:"Linked survey enquiry",status:"new",data:{location:fixture.ids.site,service:service.id}});
  const archive={kind:"service",id:service.id,title:service.title,version:service.version,status:"archived"};
  const blocked=await page.request.post("/api/record",{data:archive});
  expect(blocked.status()).toBe(409);
  expect((await blocked.json()).code).toBe("DEPENDENCY");
  await put({kind:"request",id:request.id,title:request.title,version:request.version,status:"archived"});
  const archived=await put(archive);
  await signIn(guest,fixture.guestEmail);
  expect((await guest.request.post("/api/configuration/restore",{data:{id:archived.id,version:archived.version}})).status()).toBe(403);
  await signIn(guest,fixture.scopedEmail);
  expect((await guest.request.post("/api/record",{data:{...archive,version:archived.version,status:"active"}})).status()).toBe(403);
  await page.goto("/workspace?record="+archived.id);
  const restore=dialog(page).getByRole("button",{name:"Restore configuration",exact:true});
  await expect(restore).toBeVisible();
  await restore.scrollIntoViewIfNeeded();
  await page.screenshot({path:"artifacts/configuration-restore.png",animations:"disabled",fullPage:true});
  await restore.click();
  await expect(dialog(page).getByText("Configuration restored.",{exact:true})).toBeVisible();
  const restored=(await (await page.request.get("/api/workspace")).json()).records.find((item:AppRecord)=>item.id===service.id);
  expect(restored).toMatchObject({status:"active",data:{public:false}});

  const racing=await put({kind:"service",title:"Seasonal diagnostic",status:"active",data:{location:fixture.ids.site}});
  const parallel=await Promise.all([
    page.request.post("/api/record",{data:{...archive,id:racing.id,title:racing.title,version:racing.version}}),
    page.request.post("/api/record",{data:{kind:"request",title:"Concurrent service enquiry",status:"new",
      data:{location:fixture.ids.site,service:racing.id}}}),
  ]);
  expect(parallel.filter(response=>response.ok())).toHaveLength(1);
});

test("photo batches report individual failures and keep the successful files",async ({page})=>{
  await signIn(page);
  await page.goto("/workspace?record="+fixture.ids.primary);
  await dialog(page).getByRole("button",{name:"Activity",exact:true}).click();
  const input=dialog(page).getByLabel("Attach photos or PDFs");
  await expect(input).toBeEnabled();
  const image=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jG2kAAAAASUVORK5CYII=","base64");
  await input.setInputFiles([
    {name:"Before.png",mimeType:"image/png",buffer:image},
    {name:"Invalid.png",mimeType:"image/png",buffer:Buffer.from("invalid image")},
    {name:"After.png",mimeType:"image/png",buffer:image},
  ]);
  await expect(dialog(page).getByRole("link",{name:"Before.png",exact:true})).toBeVisible();
  await expect(dialog(page).getByRole("link",{name:"After.png",exact:true})).toBeVisible();
  await expect(dialog(page).getByText(/Invalid\.png: Use a JPEG/)).toBeVisible();
  await expect(dialog(page).getByRole("link",{name:"Invalid.png",exact:true})).toHaveCount(0);
  await dialog(page).getByRole("heading",{name:"Attachments",exact:true}).scrollIntoViewIfNeeded();
  await page.screenshot({path:"artifacts/batch-attachments.png",animations:"disabled",fullPage:true});
  const {admin,must}=await import("../../lib/database");
  if(!["127.0.0.1","localhost"].includes(new URL(process.env.NEXT_PUBLIC_SUPABASE_URL??"").hostname))
    throw new Error("The attachment contention test requires disposable local data.");
  const db=admin();
  const id=fixture.ids.primary;
  const count=must(await db.from("app_files").select("id").eq("record_id",id))!.length;
  must(await db.from("app_files").insert(Array.from({length:19-count},(_,index)=>({
    record_id:id,path:id+"/synthetic-"+index,filename:"Synthetic placeholder.png",mime:"image/png",
  }))));
  const before=must(await db.storage.from("app-files").list(id))!.length;
  const raced=await Promise.all(["Final A.png","Final B.png"].map(name=>page.request.post("/api/file",
    {multipart:{id,file:{name,mimeType:"image/png",buffer:image}}})));
  expect(raced.filter(response=>response.ok())).toHaveLength(1);
  expect(must(await db.from("app_files").select("id").eq("record_id",id))).toHaveLength(20);
  expect(must(await db.storage.from("app-files").list(id))).toHaveLength(before+1);
});

test("the workspace appearance persists for this profile and public pages stay separate",async ({page})=>{
  await signIn(page);
  const appearance=page.getByRole("button",{name:"Dark workspace appearance"});
  const shell=page.locator(".workspace-shell");
  await expect(shell).toHaveAttribute("data-theme","light");
  await appearance.click();
  await expect(shell).toHaveAttribute("data-theme","dark");
  await page.reload();
  await expect(appearance).toHaveAttribute("aria-pressed","true");
  await expect(shell).toHaveAttribute("data-theme","dark");
  await page.screenshot({path:"artifacts/dark-workspace.png",animations:"disabled",fullPage:true});
  await page.goto("/request");
  await expect(page.locator("[data-theme='dark']")).toHaveCount(0);
});

testWithGuest("estimate review is versioned and customer links follow authorization",async({page,guest})=>{
  await signIn(page);
  const create=async(kind:string,title:string,data:Record<string,unknown>,status?:string)=>{
    const response=await page.request.post("/api/record",{data:{kind,title,data,status}});
    expect(response.ok(),await response.text()).toBeTruthy();
    return await response.json() as AppRecord;
  };
  const customer=await create("customer","Synthetic estimate recipient",{email:uniqueEmail("estimate")},"active");
  const estimate=await create("estimate","Synthetic reviewed estimate",{customer:customer.id,notes:"Version A",amount:"25"},"sent");
  const share=async()=> {
    const response=await page.request.post("/api/share",{data:{id:estimate.id}});
    expect(response.ok(),await response.text()).toBeTruthy();
    return String((await response.json()).url).split("/").at(-1)!;
  };
  const token=await share();
  await guest.goto("/portal/"+token);
  await expect(guest.getByText("Version A",{exact:true})).toBeVisible();
  await guest.getByRole("button",{name:"Accept estimate",exact:true}).click();
  await guest.getByLabel("Full name",{exact:true}).fill("Synthetic recipient");
  await guest.getByLabel("I agree to the terms shown above.").check();
  const edit=await page.request.post("/api/record",{data:{id:estimate.id,kind:"estimate",title:estimate.title,version:estimate.version,data:{notes:"Version B"}}});
  expect(edit.ok(),await edit.text()).toBeTruthy();
  const updated=await edit.json() as AppRecord;
  await guest.getByRole("button",{name:"Confirm acceptance",exact:true}).click();
  await expect(guest.getByText("Version B",{exact:true})).toBeVisible();
  await expect(guest.getByText(/Review the current terms/)).toBeVisible();
  expect((await guest.request.post("/api/portal",{data:{token,command:"accept",text:"Synthetic recipient",version:updated.version,agreement:false}})).status()).toBe(400);
  await accept(guest,"Accept estimate");
  const final=await page.request.get("/api/workspace").then(response=>response.json());
  const row=(final.records as AppRecord[]).find(item=>item.id===estimate.id)!;
  expect(row.data.signed_version).toBe(updated.version);
  expect(row.data.signed_agreement).toBe(true);
  const rename=await page.request.post("/api/record",{data:{id:estimate.id,kind:"estimate",title:"Changed agreement",version:row.version}});
  expect(rename.status()).toBe(409);
  const changed=await page.request.post("/api/record",{data:{id:customer.id,kind:"customer",title:customer.title,version:customer.version,data:{email:uniqueEmail("updated")}}});
  expect(changed.ok(),await changed.text()).toBeTruthy();
  expect((await guest.request.get("/api/portal?token="+token)).status()).toBe(404);
  expect((await guest.request.get("/api/portal?token="+await share())).status()).toBe(200);

  const office=await create("estimate","Synthetic office-recorded estimate",{customer:customer.id,notes:"Recorded terms",amount:"25"},"sent");
  const officeResponse=await page.request.post("/api/record",{data:{id:office.id,kind:"estimate",title:office.title,version:office.version,status:"accepted"}});
  expect(officeResponse.ok(),await officeResponse.text()).toBeTruthy();
  const recorded=await officeResponse.json() as AppRecord;
  expect(recorded.data.office_accepted_by).toBe(fixture.owner);
  expect(recorded.data.office_accepted_version).toBe(recorded.version);
  expect(recorded.data.office_accepted_at).toBeTruthy();
  expect(recorded.data.signed_name).toBeUndefined();
});

test("public quote retries and guest messages are bounded by their operation identity",async({page})=>{
  const input={requestId:randomUUID(),mode:"request",name:"Synthetic quote retry",email:uniqueEmail("retry"),
    data:{address:"10 Demo Lane",notes:"Synthetic inspection"}};
  const firstRequest=await page.request.post("/api/intake",{data:input});
  expect(firstRequest.status(),await firstRequest.text()).toBe(201);
  const initial=await firstRequest.json();
  const retry=await page.request.post("/api/intake",{data:input});
  expect(retry.status(),await retry.text()).toBe(200);
  expect((await retry.json()).id).toBe(initial.id);
  expect((await page.request.post("/api/intake",{data:{...input,data:{...input.data,notes:"Changed intent"}}})).status()).toBe(409);
  expect((await page.request.post("/api/intake",{data:{...input,requestId:randomUUID(),data:{address:" ",notes:"Missing address"}}})).status()).toBe(400);
  const token=initial.portal.split("/").at(-1);
  const message={token,command:"message",text:"Synthetic update",request:randomUUID()};
  for(let i=0;i<2;i++)expect((await page.request.post("/api/portal",{data:message})).ok()).toBeTruthy();
  expect((await page.request.post("/api/portal",{data:{...message,text:"Conflicting update"}})).status()).toBe(409);
});

test("the same workspace creation attempt opens the existing record after retry",async({page})=>{
  await signIn(page);
  const draft={requestId:randomUUID(),kind:"request",title:"Synthetic retryable record",status:"new",data:{notes:"Synthetic"}};
  const first=await page.request.post("/api/record",{data:draft});
  expect(first.status(),await first.text()).toBe(201);
  const second=await page.request.post("/api/record",{data:draft});
  expect(second.status(),await second.text()).toBe(200);
  expect((await second.json()).id).toBe((await first.json()).id);
  expect((await page.request.post("/api/record",{data:{...draft,title:"Conflicting create"}})).status()).toBe(409);
});

test("the demo public surface stays out of search and request modes follow the URL",async({page})=>{
  const root=await page.request.get("/");
  expect(root.ok()).toBeTruthy();
  expect(await root.text()).toMatch(/name="robots" content="noindex, nofollow"/);
  const robots=await page.request.get("/robots.txt");
  expect(robots.ok()).toBeTruthy();
  expect(await robots.text()).not.toMatch(/Sitemap:/);
  const sitemap=await page.request.get("/sitemap.xml");
  expect(await sitemap.text()).not.toContain("<loc>");
  const request=await page.request.get("/request?mode=request");
  expect(request.headers()["x-robots-tag"]).toMatch(/noindex/);
  await page.goto("/request?mode=service");
  await page.getByRole("button",{name:"Request a quote",exact:true}).click();
  await expect(page).toHaveURL(/mode=request/);
  await expect(page.getByRole("heading",{name:"Request a quote",exact:true})).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading",{name:"Request a quote",exact:true})).toBeVisible();
});

test("customer pages enforce framing and script policies while the form loads",async({page,baseURL})=>{
  const response=await page.goto("/request?mode=request");
  expect(response?.headers()["x-frame-options"]).toBe("DENY");
  const policy=response?.headers()["content-security-policy"]??"";
  expect(policy).toContain("frame-ancestors 'none'");
  expect(policy).toMatch(/script-src [^;]*'nonce-[^']+'/);
  expect(policy.split(";").find(directive=>directive.trim().startsWith("script-src"))).not.toContain("'unsafe-inline'");
  await expect(page.getByRole("heading",{name:"Request a quote",exact:true})).toBeVisible();
  await page.getByLabel("Name",{exact:true}).fill("Synthetic CSP visitor");
  expect(await page.getByLabel("Name",{exact:true}).inputValue()).toBe("Synthetic CSP visitor");
  await page.goto("about:blank");
  await page.setContent('<iframe src="'+baseURL+'/request?mode=request"></iframe>');
  const frame=page.frames().at(-1);
  await expect.poll(async()=>frame?.url(),{timeout:5000}).toMatch(/chrome-error|about:blank/);
});

test("a creation response lost before reload recovers the saved record",async({page})=>{
  await signIn(page);
  await page.getByTestId("nav-request").click();
  await page.getByRole("button",{name:"New service request",exact:true}).click();
  const title="Synthetic recovered creation "+randomUUID().slice(0,8);
  await dialog(page).getByLabel("Name",{exact:true}).fill(title);
  await page.route("**/api/record",async route=>{
    if(route.request().method()==="POST"){
      const result=await route.fetch();
      expect(result.status()).toBe(201);
      await route.abort("failed");
    }else await route.continue();
  });
  await dialog(page).getByRole("button",{name:"Create service request",exact:true}).click();
  await expect(dialog(page).getByRole("alert")).toBeVisible();
  await page.unroute("**/api/record");
  await page.reload();
  await expect(dialog(page).getByRole("heading",{name:title,exact:true})).toBeVisible({timeout:30000});
  const records=(await (await page.request.get("/api/workspace")).json()).records as AppRecord[];
  expect(records.filter(row=>row.title===title)).toHaveLength(1);
});

test("a settled partial refund is recovered after the acknowledgement is lost",async({page})=>{
  await signIn(page);
  const title="Synthetic refund recovery "+randomUUID().slice(0,8);
  const invoiceResponse=await page.request.post("/api/record",{data:{kind:"invoice",title,
    status:"open",data:{customer:fixture.ids.member,location:fixture.ids.site,amount:"100"}}});
  expect(invoiceResponse.ok(),await invoiceResponse.text()).toBeTruthy();
  const invoice=await invoiceResponse.json() as AppRecord;
  const start=await page.request.post("/api/payments/start",{data:{id:invoice.id,purpose:"invoice"}});
  expect(start.ok(),await start.text()).toBeTruthy();
  const charge=await start.json();
  const paid=await page.request.post("/api/payments/demo",{data:{id:invoice.id,payment:charge.payment}});
  expect(paid.ok(),await paid.text()).toBeTruthy();
  const beforeRefund=(await page.request.get("/api/record?id="+invoice.id).then(response=>response.json())).record as AppRecord;
  expect(beforeRefund.status).toBe("paid");
  await page.goto("/workspace?record="+invoice.id);
  await dialog(page).getByRole("button",{name:"Customer tools",exact:true}).click();
  await dialog(page).getByRole("button",{name:"Refund",exact:true}).click();
  await dialog(page).getByLabel("Refund amount (blank for remaining)",{exact:true}).fill("10");
  await page.route("**/api/payments/refund",async route=>{
    const response=await route.fetch();expect(response.ok(),await response.text()).toBeTruthy();
    await route.abort("failed");
  });
  await dialog(page).getByRole("button",{name:"Confirm refund",exact:true}).click();
  await expect(dialog(page).locator('.drawer-content > [role="alert"]')).toBeVisible();
  await page.unroute("**/api/payments/refund");
  await page.route("**/api/workspace",async route=>{
    const response=await route.fetch();
    const body=await response.json();
    await route.fulfill({response,json:{...body,records:(body.records as AppRecord[]).filter(row=>row.id!==invoice.id)}});
  });
  await page.route("**/api/search",async route=>{
    const response=await route.fetch();
    const matches=await response.json() as AppRecord[];
    await route.fulfill({response,json:matches.map(row=>row.id===invoice.id?beforeRefund:row)});
  });
  await page.reload();
  await page.getByRole("button",{name:"Search workspace",exact:true}).click();
  await page.getByLabel("Search all records").fill(title);
  await page.getByRole("button",{name:"Search",exact:true}).click();
  await page.getByRole("button",{name:new RegExp(title)}).click();
  await dialog(page).getByRole("button",{name:"Customer tools",exact:true}).click();
  await expect(dialog(page).getByRole("button",{name:"Refund",exact:true})).toBeVisible();
  await page.route("**/api/record?id="+invoice.id,route=>route.abort("failed"));
  await dialog(page).getByRole("button",{name:"Refund",exact:true}).click();
  await expect(dialog(page).locator('.drawer-content > [role="alert"]')).toBeVisible();
  await page.unroute("**/api/record?id="+invoice.id);
  await dialog(page).getByRole("button",{name:"Refund",exact:true}).click();
  await expect(dialog(page).getByText(/The earlier refund was recorded/)).toBeVisible();
  await expect(dialog(page).getByRole("button",{name:"Confirm refund",exact:true})).toHaveCount(0);
  await expect(dialog(page).locator(".totals").getByText("$90.00",{exact:true})).toBeVisible();
  await expect(dialog(page).locator(".drawer-header").getByText("Open",{exact:true})).toBeVisible();
  const details=await page.request.get("/api/record?id="+invoice.id).then(response=>response.json());
  expect(details.record).toMatchObject({id:invoice.id,status:"open",data:{paid_cents:9000}});
  expect(details.payments.find((payment:{id:string})=>payment.id===charge.payment).refunded).toBe(1000);
  await dialog(page).getByRole("button",{name:"Details",exact:true}).click();
  await expect(dialog(page).getByLabel("Status",{exact:true})).toHaveValue("open");

  await dialog(page).getByLabel("Name",{exact:true}).fill("Synthetic unsaved draft");
  await dialog(page).getByRole("button",{name:"Customer tools",exact:true}).click();
  await dialog(page).getByLabel("Receipt amount",{exact:true}).fill("10");
  await dialog(page).getByRole("button",{name:"Record receipt",exact:true}).click();
  await expect(dialog(page).getByText("Offline receipt recorded.",{exact:true})).toBeVisible();
  await dialog(page).getByRole("button",{name:"Details",exact:true}).click();
  await expect(dialog(page).getByLabel("Name",{exact:true})).toHaveValue("Synthetic unsaved draft");
  await expect(dialog(page).getByRole("button",{name:"Save changes",exact:true})).toBeDisabled();
  await dialog(page).getByRole("button",{name:"Discard edits and refresh",exact:true}).click();
  await expect(dialog(page).getByLabel("Name",{exact:true})).toHaveValue(title);
  await expect(dialog(page).getByLabel("Status",{exact:true})).toHaveValue("paid");
});
