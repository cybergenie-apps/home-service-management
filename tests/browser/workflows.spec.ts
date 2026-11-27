import { test, expect, type Page } from "@playwright/test";
import { readFileSync, mkdirSync } from "node:fs";
import { createHmac, randomUUID } from "node:crypto";
import { definition } from "../../lib/definition";
import type { AppRecord } from "../../lib/model";
import { localInput } from "../../lib/validation";

test.describe.configure({mode:"serial"});
const fixture = JSON.parse(readFileSync("artifacts/demo.json","utf8")) as {
  ids:Record<string,string>;vendor:string;ownerEmail:string;vendorEmail:string;guestEmail:string;
  otherEmail:string;password:string;unusedAt:string;unusedEnd:string;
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
  await expect(page.getByRole("heading",{name:"Overview",exact:true})).toBeVisible();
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
    await expect(page.getByText("Loading availability…")).toHaveCount(0);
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
  const badText = await page.request.post("/api/webhooks/linq",{data:{id:"fixture"}});
  expect(badText.status()).toBe(400);
  expect((await page.request.get("/api/cron")).status()).toBe(401);
  await signIn(page);
  const processed = await page.request.post("/api/outbox/run",{data:{}});
  expect(processed.ok(),await processed.text()).toBeTruthy();
  expect((await processed.json()).claimed).toBeGreaterThan(0);
});


test("signed Linq opt-out suppresses later texts without contacting a carrier",async ({page}) => {
  const body = JSON.stringify({event_id:"evt_fixture_"+randomUUID(),event_type:"message.received",
    data:{from:"+14155550101",parts:[{type:"text",value:"STOP"}]}});
  const timestamp = String(Math.floor(Date.now()/1000));
  const signed = createHmac("sha256",process.env.LINQ_WEBHOOK_SECRET!).update(timestamp+"."+body).digest("hex");
  const delivered = await page.request.post("/api/webhooks/linq",{data:body,
    headers:{"content-type":"application/json","x-webhook-timestamp":timestamp,"x-webhook-signature":signed}});
  expect(delivered.ok(),await delivered.text()).toBeTruthy();
  expect((await delivered.json()).next).toBe("opted_out");
  await signIn(page);
  const id = definition.slug==="tour-booking" ? fixture.ids.offer : definition.slug==="studio-booking" ?
    fixture.ids.otherRecord : fixture.ids.primary;
  if (definition.slug==="tour-booking" || definition.slug==="studio-booking") return;
  const result=await page.request.post("/api/message",{data:{id,channel:"sms",subject:"Synthetic update",body:"Test only."}});
  expect(result.status()).toBe(409);
  expect((await result.json()).code).toBe("CONSENT");
});
