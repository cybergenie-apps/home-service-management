import { changeWorkHours,exportWorkHours,workHours } from "@/lib/work-hours";
import { jobHistory,jobHistoryRecord } from "@/lib/job-history";
import { restoreConfiguration } from "@/lib/restore-configuration";
import { changeHomeCredit,listHomeCredits } from "@/lib/home-credit";
import { readDocumentSnapshot, revokeMessageLinks } from "@/lib/document-snapshot";
import { businessReport } from "@/lib/business-report";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { changeFieldTask,clockWork,fieldWork,recordJobMaterial } from "@/lib/field-work";
import { offlinePayment, reverseOfflinePayment } from "@/lib/offline-payments";
import { admin, appOrigin, integrationsMode, must } from "@/lib/database";
import { actor, appResponse, authClient, jsonBody, route, sameOrigin } from "@/lib/http";
import { portalAction, portalRecord, portalView, publicCatalog, submitIntake } from "@/lib/intake";
import { handleTwilioSms, handleTwilioStatus, listSmsReview, resolveSmsReply, readMessageAttempt, processMessages, queueMaintenanceAlert, queueMessage, queueUpdate } from "@/lib/messages";
import { handleTwilioVoice } from "@/lib/twilio";
import { paymentPurposes, type Profile } from "@/lib/model";
import { exportRecords, fileDownload, importRecords, inviteTeam, processScheduledRecords, publishUpdates,
  recordDetails, shareRecord, teamDirectory, uploadFile } from "@/lib/operations";
import { beginCheckout, completeDemoPayment, handleStripeWebhook, manageSubscription, readRefundAttempt, reconcileCheckout, refundPayment } from "@/lib/payments";
import { assertOperator, defaultZone, listWorkspace, readRecordAttempt, recordById, saveRecord, visibleRecord } from "@/lib/records";
import { AppError, draftSchema, intakeSchema, parse, uuid } from "@/lib/validation";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Context = {params:Promise<{path:string[]}>};
const token = z.string().min(32).max(128);
const checkoutSchema = z.object({id:uuid.optional(),token:token.optional(),purpose:z.enum(paymentPurposes)});
const completeSchema = z.object({id:uuid.optional(),token:token.optional(),payment:uuid});
const readToken=(url:URL)=>{
  const result=token.safeParse(url.searchParams.get("token"));
  if(!result.success)throw new AppError("This link is missing or expired. Ask the business for a new link.",404,"NOT_FOUND");
  return result.data;
};

async function handleGet(request:Request, path:string[]) {
  const action = path.join("/");
  const url = new URL(request.url);
  switch (action) {
    case "health":
      must(await admin().from("app_records").select("id").limit(1));
      return appResponse({ok:true});
    case "workspace": {
      const profile = await actor();
      const [records,team] = await Promise.all([listWorkspace(profile),teamDirectory(profile)]);
      return appResponse({profile,records,team,zone:defaultZone,mode:integrationsMode()});
    }
    case "business-report": return appResponse(await businessReport(await actor(),url.searchParams));
    case "documents/snapshot":
      return appResponse(await readDocumentSnapshot(await actor(),parse(uuid,url.searchParams.get("id")),parse(uuid,url.searchParams.get("message"))));
    case "sms/review": return appResponse(await listSmsReview(await actor()));
    case "invoice/credit": return appResponse(await listHomeCredits(await actor(),parse(uuid,url.searchParams.get("id"))));
    case "public":
      return appResponse(await publicCatalog());
    case "jobs/hours": return appResponse(await workHours(await actor(),url.searchParams));
    case "jobs/hours/export": return exportWorkHours(await actor(),url.searchParams);
    case "jobs/history": return appResponse(await jobHistory(await actor(),url.searchParams));
    case "jobs/history-record": return appResponse(await jobHistoryRecord(await actor(),parse(uuid,url.searchParams.get("id"))));
    case "jobs/work": return appResponse(await fieldWork(await actor(),parse(uuid,url.searchParams.get("id"))));
    case "portal": {
      const db = admin();
      return appResponse(await portalView(db,await portalRecord(db,readToken(url))));
    }
    case "payments/refund-attempt": return appResponse(await readRefundAttempt(await actor(),parse(uuid,url.searchParams.get("id")),
      parse(uuid,url.searchParams.get("payment")),parse(uuid,url.searchParams.get("request"))));
    case "message/attempt": return appResponse(await readMessageAttempt(await actor(),parse(uuid,url.searchParams.get("id")),
      parse(uuid,url.searchParams.get("request"))));
    case "record/attempt": return appResponse(await readRecordAttempt(await actor(),parse(uuid,url.searchParams.get("request"))));
    case "record":
      return appResponse(await recordDetails(await actor(),parse(uuid,url.searchParams.get("id"))));
    case "export": {
      const kind = parse(z.string().min(2).max(40),url.searchParams.get("kind"));
      const csv = await exportRecords(kind,await actor());
      return new Response(csv,{headers:{"Content-Type":"text/csv; charset=utf-8",
        "Content-Disposition":'attachment; filename="'+kind+'.csv"',"Cache-Control":"no-store"}});
    }
    case "file":
      return Response.redirect(await fileDownload(await actor(),parse(uuid,url.searchParams.get("id"))),303);
    case "cron": {
      const secret = process.env.CRON_SECRET;
      const received = request.headers.get("authorization") ?? "";
      if (!secret || secret.length < 24 || !secureEqual(received,"Bearer "+secret)) {
        throw new AppError("Missing cron authorization.",401);
      }
      const records = await processScheduledRecords();
      return appResponse({...records,...await processMessages()});
    }
    default: return appResponse({error:"This route is not available."},404);
  }
}

function secureEqual(a:string,b:string) {
  const first = Buffer.from(a);
  const second = Buffer.from(b);
  return first.length === second.length && timingSafeEqual(first,second);
}

async function doAuth(input:unknown) {
  const next = parse(z.object({
    command:z.enum(["password","email","google","logout"]),
    email:z.email().optional(),password:z.string().max(200).optional(),
  }),input);
  const supabase = await authClient();
  if (next.command === "logout") {
    await supabase.auth.signOut({scope:"local"});
    return appResponse({status:"signed_out"});
  }
  if (next.command === "password") {
    if (!next.email || !next.password) throw new AppError("Enter your email and password.");
    const result = await supabase.auth.signInWithPassword({email:next.email,password:next.password});
    if (result.error) throw new AppError("Check your email and password.",401);
    return appResponse({status:"signed_in"});
  }
  if (next.command === "email") {
    if (!next.email) throw new AppError("Enter your email.");
    await supabase.auth.signInWithOtp({email:next.email,options:{
      shouldCreateUser:false,emailRedirectTo:appOrigin()+"/auth/callback",
    }});
    return appResponse({status:"email_requested"});
  }
  if (process.env.GOOGLE_SIGN_IN_ENABLED !== "true") throw new AppError("Google sign-in is not configured.",503);
  const result = await supabase.auth.signInWithOAuth({provider:"google",options:{
    redirectTo:appOrigin()+"/auth/callback",skipBrowserRedirect:true,
  }});
  if (result.error || !result.data.url) throw new AppError("Google sign-in could not start.",502);
  return appResponse({url:result.data.url});
}

async function permitCheckout(input:{id?:string;token?:string}):Promise<Profile|undefined> {
  return input.token ? undefined : actor();
}

async function handlePost(request:Request, path:string[]) {
  const action = path.join("/");
  if (action === "webhooks/stripe") {
    const payload = await request.text();
    if (payload.length > 128000) throw new AppError("Request too large.",413);
    return appResponse({status:await handleStripeWebhook(payload,request.headers.get("stripe-signature") ?? "")});
  }
  if (action === "webhooks/twilio/sms") return handleTwilioSms(request);
  if (action === "webhooks/twilio/status") return handleTwilioStatus(request);
  if (action === "webhooks/twilio/voice") return handleTwilioVoice(request);
  sameOrigin(request);
  if (action === "file") {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) throw new AppError("Choose a file.");
    const id = parse(uuid.optional(),form.get("id") ?? undefined);
    const permit = parse(token.optional(),form.get("token") ?? undefined);
    return appResponse(await uploadFile(file,id,permit ? undefined : await actor(),permit),201);
  }
  const input = await jsonBody(request);
  if (action === "auth") return doAuth(input);
  if (action === "intake") {
    const data = parse(intakeSchema,input);
    const {row,created,...saved} = await submitIntake(data);
    const notices = await Promise.allSettled([queueUpdate(row,"public-intake","intake:"+data.requestId),queueMaintenanceAlert(row)]);
    if (notices.some((result)=>result.status==="rejected")) console.warn("Could not queue a public intake notification");
    return appResponse(saved,created?201:200);
  }
  if (action === "portal") {
    const body = parse(z.object({token,command:z.enum(["accept","cancel","waiver","message"]),
      text:z.string().trim().max(1500).default(""),version:z.number().int().positive().optional(),agreement:z.boolean().optional(),request:uuid.optional(),reviewDigest:z.string().length(64).optional()}),input);
    if (["accept","waiver"].includes(body.command) && (body.text.length < 2 || body.text.length > 120)) {
      throw new AppError("Enter your full name to sign.");
    }
    return appResponse(await portalAction(body.token,body.command,body.text,body.version,body.agreement,body.request,body.reviewDigest));
  }
  if (action === "payments/start") {
    const body = parse(checkoutSchema,input);
    return appResponse(await beginCheckout(body,await permitCheckout(body)));
  }
  if (action === "payments/demo") {
    const body = parse(completeSchema,input);
    return appResponse(await completeDemoPayment(body,await permitCheckout(body)));
  }
  if (action === "payments/subscription") {
    const body = parse(z.object({id:uuid.optional(),token:token.optional(),
      command:z.enum(["portal","pause","resume","cancel"])}),input);
    return appResponse(await manageSubscription(body,await permitCheckout(body)));
  }
  const profile = await actor();
  switch (action) {
    case "record": {
      const body = parse(draftSchema,input);
      const previous = body.id ? await recordById(admin(),body.id) : undefined;
      const {row,reused} = await saveRecord(body,profile);
      if(!reused)await publishUpdates(row,previous);
      return appResponse({...visibleRecord(profile,row),operation_reused:reused},body.id||reused?200:201);
    }
    case "share": {
      const body = parse(z.object({id:uuid}),input);
      return appResponse(await shareRecord(profile,body.id));
    }
    case "message": {
      const body = parse(z.object({id:uuid,channel:z.enum(["sms","email"]),subject:z.string().trim().min(1).max(150),
        body:z.string().trim().min(1).max(3200),link:z.boolean().default(true),due:z.iso.datetime({offset:true}).optional(),request:uuid.optional()}),input);
      const row = await recordById(admin(),body.id);
      return appResponse(await queueMessage(row,{...body,dedup:body.request?"manual:"+profile.id+":"+body.request:undefined},profile),201);
    }
    case "team": {
      const body = parse(z.object({name:z.string().trim().min(1).max(120),email:z.email(),
        role:z.enum(["manager","staff","vendor","customer","technician"]),location:uuid.optional(),customer:uuid.optional()}),input);
      return appResponse(await inviteTeam(profile,body),201);
    }
    case "import": {
      const body = parse(z.object({kind:z.string(),csv:z.string().max(60000),preview:z.boolean()}),input);
      return appResponse(await importRecords(body.kind,body.csv,body.preview,profile));
    }
    case "jobs/site": {
      assertOperator(profile);
      const body=parse(z.object({id:uuid,version:z.number().int().positive()}),input);
      return appResponse(must(await admin().rpc("app_link_home_job_site",{p_actor:profile.id,p_job:body.id,p_version:body.version})));
    }
    case "jobs/hours": return appResponse(await changeWorkHours(profile,input));
    case "configuration/restore": {
      const body=parse(z.object({id:uuid,version:z.number().int().positive()}),input);
      return appResponse(await restoreConfiguration(profile,body.id,body.version));
    }
    case "jobs/tasks": return appResponse(await changeFieldTask(profile,input));
    case "jobs/clock": return appResponse(await clockWork(profile,input));
    case "jobs/material": return appResponse(await recordJobMaterial(profile,input));
    case "search": {
      assertOperator(profile);
      const body=parse(z.object({query:z.string().trim().min(2).max(100)}),input);
      return appResponse(must(await admin().rpc("app_operator_search",{
        p_actor:profile.id,p_term:body.query,p_kinds:["customer", "site", "job", "invoice", "estimate", "project", "equipment"],
      })));
    }
    case "sms/review": {
      const body=parse(z.object({sid:z.string().max(40),record:uuid.optional()}),input);
      return appResponse(await resolveSmsReply(profile,body.sid,body.record));
    }
    case "documents/revoke": {
      const body=parse(z.object({id:uuid,message:uuid}),input);
      return appResponse(await revokeMessageLinks(profile,body.id,body.message));
    }
    case "invoice/credit": return appResponse(await changeHomeCredit(profile,input));
    case "payments/offline": return appResponse(await offlinePayment(input,profile),201);
    case "payments/offline/reverse": return appResponse(await reverseOfflinePayment(input,profile));
    case "payments/refund": {
      const body = parse(z.object({id:uuid,payment:uuid,request:uuid,amount:z.number().int().positive().optional()}),input);
      return appResponse(await refundPayment(await recordById(admin(),body.id),body.payment,body.request,body.amount,profile));
    }
    case "payments/reconcile": {
      const body=parse(z.object({id:uuid,payment:uuid,session:z.string().regex(/^cs_[A-Za-z0-9_]+$/).max(250).optional()}),input);
      return appResponse(await reconcileCheckout(await recordById(admin(),body.id),body.payment,body.session,profile));
    }
    case "outbox/run": {
      assertOperator(profile);
      if (integrationsMode() !== "demo") throw new AppError("Scheduled processing is configured on the host.",403);
      return appResponse({...await processScheduledRecords(),...await processMessages()});
    }
    default: return appResponse({error:"This route is not available."},404);
  }
}

export async function GET(request:Request,context:Context) {
  const {path} = await context.params;
  return route((req) => handleGet(req,path))(request);
}
export async function POST(request:Request,context:Context) {
  const {path} = await context.params;
  return route((req) => handlePost(req,path))(request);
}
