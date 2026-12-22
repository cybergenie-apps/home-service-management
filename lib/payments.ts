import Stripe from "stripe";
import type { AppRecord, Charge, PaymentPurpose, Profile } from "./model";
import { admin, appOrigin, first, integrationsMode, must } from "./database";
import { allowedPayments } from "./payment-rules";
import { assertManager, assertReader, entityFor, recordById } from "./records";
import { AppError } from "./validation";
import { portalRecord, tokenHash } from "./intake";

function stripeClient() {
  const key = integrationsMode() === "demo" ? "sk_test_local" : process.env.STRIPE_SECRET_KEY;
  if (!key) throw new AppError("Stripe is not connected. See the deployment guide.",503,"PAYMENTS_DISABLED");
  return new Stripe(key,{timeout:12000,maxNetworkRetries:1});
}

function webhookSecret() {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) throw new AppError("The Stripe webhook secret is missing.",503,"CONFIG");
  return secret;
}

function identifier(input: string | {id:string} | null | undefined) {
  return typeof input === "string" ? input : input?.id ?? null;
}

async function authorizedRecord(id: string | undefined, token: string | undefined, profile: Profile | undefined) {
  const db = admin();
  if (token) return portalRecord(db,token);
  if (!id || !profile) throw new AppError("Open a customer link or sign in.",401);
  const target = await recordById(db,id);
  assertReader(profile,target);
  if (profile.role === "vendor") throw new AppError("Vendors cannot collect payments.",403);
  return target;
}

export async function beginCheckout(
  input: {id?:string;token?:string;purpose:PaymentPurpose},
  profile?: Profile,
) {
  const row = await authorizedRecord(input.id,input.token,profile);
  const mode = integrationsMode();
  if (mode === "disabled") throw new AppError("Online payments are off for this installation.",503,"PAYMENTS_DISABLED");
  const rule = allowedPayments(entityFor(row.kind),row).find(({purpose}) => purpose === input.purpose);
  if (!rule) throw new AppError("This charge is no longer available.",409,"PAYMENT");
  const cadence = rule.period && row.data[rule.period];
  const period = cadence === "month" || cadence === "year" ? cadence : null;
  const db = admin();
  const stripe = stripeClient();
  if (mode !== "demo") webhookSecret();
  const charge = first(must(await db.rpc("app_begin_payment",{
    p_record:row.id,p_version:row.version,p_purpose:rule.purpose,p_amount:rule.amount,
    p_period:period,p_target:rule.target ?? null,p_portal_hash:input.token?tokenHash(input.token):null,
  })) as Charge | Charge[]);
  if (mode === "demo") return {payment:charge.id,amount:charge.amount,mode:"demo" as const,url:null};
  if (charge.checkout_url) return {payment:charge.id,amount:charge.amount,mode:"stripe" as const,url:charge.checkout_url};
  const returnTo = appOrigin() + (input.token ? "/portal/" + input.token : "/workspace?record=" + row.id);
  const chargeMetadata = {payment_id:charge.id,record_id:row.id};
  const session = await stripe.checkout.sessions.create({
    mode:period ? "subscription" : "payment",
    success_url:returnTo,
    cancel_url:returnTo,
    metadata:chargeMetadata,
    client_reference_id:row.id,
    ...(period ? {subscription_data:{metadata:chargeMetadata}} : {
      payment_intent_data:{metadata:chargeMetadata},
    }),
    line_items:[{quantity:1,price_data:{
      currency:"usd",unit_amount:charge.amount,product_data:{name:row.title},
      ...(period ? {recurring:{interval:period}} : {}),
    }}],
  },{idempotencyKey:"cybergenie-checkout-" + charge.id}).catch(() => {
    throw new AppError("Stripe could not start checkout. Try again shortly.",502,"PROVIDER");
  });
  if (!session.url) throw new AppError("Stripe returned no checkout link.",502,"PROVIDER");
  must(await db.from("app_payments").update({provider_checkout:session.id,checkout_url:session.url}).eq("id",charge.id));
  return {payment:charge.id,amount:charge.amount,mode:"stripe" as const,url:session.url};
}

type PaymentEvent = {
  payment: string;
  category: string;
  amount: number;
  currency: string;
  checkout: string | null;
  intent: string | null;
  subscription: string | null;
  timestamp: number;
};

async function applyPaymentEvent(id: string, payload: PaymentEvent) {
  const db = admin();
  return must(await db.rpc("app_apply_payment",{
    p_event_id:id,p_payment:payload.payment,p_category:payload.category,p_amount:payload.amount,
    p_currency:payload.currency,p_checkout:payload.checkout,p_intent:payload.intent,p_subscription:payload.subscription,p_occurred_at:payload.timestamp,
  })) as string;
}

export async function handleStripeWebhook(raw: string, signature: string) {
  let event: Stripe.Event;
  try {
    event = stripeClient().webhooks.constructEvent(raw,signature,webhookSecret());
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("Invalid Stripe signature.",400,"SIGNATURE");
  }
  const db = admin();
  const empty: Omit<PaymentEvent,"payment"|"category"> = {
    amount:0,currency:"usd",checkout:null,intent:null,subscription:null,timestamp:event.created ?? 0,
  };
  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded" ||
    event.type === "checkout.session.expired") {
    const session = event.data.object;
    const payment = session.metadata?.payment_id;
    if (!payment || (event.type !== "checkout.session.expired" && session.payment_status !== "paid")) return "ignored";
    return applyPaymentEvent(event.id,{
      payment,category:event.type === "checkout.session.expired" ? "expired" : "paid",
      amount:session.amount_total ?? 0,currency:session.currency ?? "",checkout:session.id,
      intent:identifier(session.payment_intent),subscription:identifier(session.subscription),timestamp:event.created ?? 0,
    });
  }
  if (event.type === "charge.refunded") {
    const charge = event.data.object;
    const intent = identifier(charge.payment_intent);
    if (!intent) return "ignored";
    const found = must(await db.from("app_payments").select("id").eq("provider_intent",intent).maybeSingle()) as {id:string}|null;
    if (!found) return "ignored";
    return applyPaymentEvent(event.id,{...empty,payment:found.id,category:"refund",amount:charge.amount_refunded,intent});
  }
  if (event.type === "invoice.paid" || event.type === "invoice.payment_failed") {
    const invoice = event.data.object;
    const details = invoice.parent?.subscription_details;
    if (!details || invoice.billing_reason !== "subscription_cycle") return "ignored";
    const subscription = identifier(details.subscription);
    const payment = details.metadata?.payment_id;
    if (!payment || !subscription) return "ignored";
    return applyPaymentEvent(event.id,{...empty,payment,subscription,
      category:event.type === "invoice.paid" ? "renewal" : "renewal_failed",
      amount:invoice.amount_paid,currency:invoice.currency});
  }
  if (event.type === "customer.subscription.deleted") {
    const sub = event.data.object;
    if (!sub.metadata.payment_id) return "ignored";
    return applyPaymentEvent(event.id,{...empty,payment:sub.metadata.payment_id,category:"subscription_ended",subscription:sub.id});
  }
  return "ignored";
}

export async function completeDemoPayment(input: {payment:string;id?:string;token?:string},profile?:Profile) {
  if (integrationsMode() !== "demo") throw new AppError("This action is available in the local demo.",404);
  const row = await authorizedRecord(input.id,input.token,profile);
  const db = admin();
  const payment = first(must(await db.from("app_payments").select("*").eq("id",input.payment)
    .eq("record_id",row.id).maybeSingle()) as Charge|null);
  const raw = JSON.stringify({
    id:"evt_demo_"+payment.id,type:"checkout.session.completed",created:Math.floor(Date.now()/1000),
    data:{object:{id:"cs_test_"+payment.id,amount_total:payment.amount,currency:"usd",payment_status:"paid",
      payment_intent:"pi_test_"+payment.id,subscription:payment.period ? "sub_test_"+payment.id : null,
      metadata:{payment_id:payment.id}}},
  });
  const signature = stripeClient().webhooks.generateTestHeaderString({payload:raw,secret:webhookSecret()});
  return {result:await handleStripeWebhook(raw,signature)};
}

export async function refundPayment(record: AppRecord,paymentId:string,requested:number | undefined,profile:Profile) {
  assertManager(profile);
  assertReader(profile,record);
  const db = admin();
  const charge = first(must(await db.from("app_payments").select("*").eq("id",paymentId)
    .eq("record_id",record.id).maybeSingle()) as Charge|null);
  const remainder = charge.amount - charge.refunded;
  const amount = requested ?? remainder;
  if (!charge.provider_intent || !["paid","issue"].includes(charge.status) || amount < 1 || amount > remainder) {
    throw new AppError("This payment cannot be refunded for that amount.",409);
  }
  const mode = integrationsMode();
  if (mode === "demo") {
    const raw = JSON.stringify({id:"evt_refund_"+charge.id+"_"+(charge.refunded+amount),type:"charge.refunded",
      data:{object:{amount_refunded:charge.refunded+amount,payment_intent:charge.provider_intent}}});
    const signature = stripeClient().webhooks.generateTestHeaderString({payload:raw,secret:webhookSecret()});
    return {status:await handleStripeWebhook(raw,signature)};
  }
  if (mode !== "live") throw new AppError("Payments are disabled.",503);
  const stripe = stripeClient();
  const refund = await stripe.refunds.create({payment_intent:charge.provider_intent,amount},{
    idempotencyKey:"cybergenie-refund-"+charge.id+"-"+charge.refunded+"-"+amount,
  }).catch(() => { throw new AppError("Stripe could not start the refund.",502,"PROVIDER"); });
  must(await db.from("app_events").insert({record_id:record.id,actor_id:profile.id,type:"refund_requested",
    detail:{amount,provider_status:refund.status}}));
  return {status:"requested"};
}


export async function manageSubscription(
  input:{id?:string;token?:string;command:"portal"|"pause"|"resume"|"cancel"},
  profile?:Profile,
) {
  const row = await authorizedRecord(input.id,input.token,profile);
  if (row.kind !== "pass") throw new AppError("Select a membership.");
  if (input.command !== "portal") {
    if (!profile) throw new AppError("Staff can manage this subscription.",403);
    assertManager(profile);
  }
  const db = admin();
  const charge = first(must(await db.from("app_payments").select("*").eq("record_id",row.id)
    .not("provider_subscription","is",null).eq("status","paid")
    .order("created_at",{ascending:false}).limit(1).maybeSingle()) as Charge|null);
  const providerId = charge.provider_subscription!;
  const mode = integrationsMode();
  if (mode !== "live" && mode !== "demo") throw new AppError("Payments are disabled.",503);
  const next = {pause:"paused",resume:"active",cancel:"ended",portal:row.status}[input.command];
  if (input.command === "portal") {
    if (mode === "demo") return {status:"demo",url:null};
    const stripe = stripeClient();
    const sub = await stripe.subscriptions.retrieve(providerId);
    const customer = identifier(sub.customer);
    if (!customer) throw new AppError("The subscription has no Stripe customer.",502);
    const portal = await stripe.billingPortal.sessions.create({customer,
      return_url:appOrigin() + (input.token ? "/portal/"+input.token : "/workspace?record="+row.id)});
    return {status:"opened",url:portal.url};
  }
  if (row.status === "ended" || input.command === "pause" && row.status !== "active" ||
    input.command === "resume" && row.status !== "paused") throw new AppError("This action is unavailable in the current status.",409);
  if (mode === "live") {
    const stripe = stripeClient();
    if (input.command === "cancel") {
      await stripe.subscriptions.cancel(providerId);
    } else {
      await stripe.subscriptions.update(providerId,{pause_collection:input.command === "pause" ? {behavior:"void"} : ""},{
        idempotencyKey:"membership-"+charge.id+"-"+input.command+"-"+row.version,
      });
    }
  }
  const result = must(await db.from("app_records").update({status:next,version:row.version+1,
    data:{...row.data,payment_status:next === "ended" ? "ended" : next === "paused" ? "paused" : "paid"},
    updated_at:new Date().toISOString()}).eq("id",row.id).eq("version",row.version).select("id"));
  if (!result?.length && input.command !== "cancel") {
    throw new AppError("Stripe accepted the change. Refresh the membership before making another update.",409,"STALE");
  }
  must(await db.from("app_events").insert({record_id:row.id,actor_id:profile?.id ?? null,
    type:"subscription_"+input.command,detail:{target:next,simulated:mode === "demo"}}));
  return {status:next,url:null};
}
