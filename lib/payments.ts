import Stripe from "stripe";
import type { AppRecord, Charge, PaymentPurpose, Profile } from "./model";
import { admin, appOrigin, first, integrationsMode, must } from "./database";
import { allowedPayments } from "./payment-rules";
import { assertManager, assertReader, entityFor, recordById } from "./records";
import { AppError, uuid } from "./validation";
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
  const parameters:Stripe.Checkout.SessionCreateParams={
    mode:period ? "subscription" : "payment",
    success_url:returnTo,cancel_url:returnTo,metadata:chargeMetadata,client_reference_id:row.id,
    ...(period?{subscription_data:{metadata:chargeMetadata}}:{payment_intent_data:{metadata:chargeMetadata}}),
    line_items:[{quantity:1,price_data:{
      currency:"usd",unit_amount:charge.amount,product_data:{name:row.title},
      ...(period?{recurring:{interval:period}}:{}),
    }}],
  };
  const attempt=first(must(await db.rpc("app_prepare_checkout",{p_payment:charge.id,p_parameters:parameters}))) as CheckoutAttempt;
  const session=await createCheckoutSession(stripe,charge,attempt);
  if (!session.url) throw new AppError("Stripe returned no checkout link. Ask a manager to reconcile this checkout.",409,"PAYMENT");
  await saveCheckoutSession(charge,session);
  return {payment:charge.id,amount:charge.amount,mode:"stripe" as const,url:session.url};
}

type CheckoutAttempt={parameters:Stripe.Checkout.SessionCreateParams;started_at:string;submissions:number};
const retryWindow=23*60*60*1000;

async function createCheckoutSession(stripe:Stripe,charge:Charge,attempt:CheckoutAttempt) {
  if(Date.now()-Date.parse(attempt.started_at)>=retryWindow)
    throw new AppError("This checkout needs verification in Stripe. Ask a manager to reconcile it.",409,"PAYMENT");
  try {
    return await stripe.checkout.sessions.create(attempt.parameters,{idempotencyKey:"cybergenie-checkout-"+charge.id});
  } catch(error) {
    if(attempt.submissions===1&&error instanceof Stripe.errors.StripeInvalidRequestError&&error.statusCode===400&&
      error.code?.startsWith("parameter_")) {
      if(must(await admin().rpc("app_close_rejected_checkout",{p_payment:charge.id})))
        throw new AppError("Stripe rejected the checkout parameters. Review the payment settings before retrying.",409,"PAYMENT");
    }
    throw new AppError("Stripe could not confirm checkout. Retry the same checkout or ask a manager to reconcile it.",502,"PROVIDER");
  }
}

async function saveCheckoutSession(charge:Charge,session:Stripe.Checkout.Session) {
  if(session.metadata?.payment_id!==charge.id || session.metadata?.record_id!==charge.record_id)
    throw new AppError("The provider checkout does not match this payment.",409,"PAYMENT");
  const stored=must(await admin().from("app_payments").update({provider_checkout:session.id,checkout_url:session.url})
    .eq("id",charge.id).or("provider_checkout.is.null,provider_checkout.eq."+session.id).select("id"));
  if(!stored?.length) throw new AppError("This payment is linked to a different checkout.",409,"PAYMENT");
}

export async function reconcileCheckout(record:AppRecord,paymentId:string,sessionId:string|undefined,profile:Profile) {
  assertManager(profile);
  assertReader(profile,record);
  const db=admin();
  const charge=first(must(await db.from("app_payments").select("*").eq("id",paymentId).eq("record_id",record.id).maybeSingle())) as Charge;
  if(charge.tender!=="stripe"||!["open","void","issue"].includes(charge.status)) throw new AppError("Choose an outstanding checkout.",409,"PAYMENT");
  if(charge.status==="void") return {status:"void"};
  const mode=integrationsMode();
  if(mode==="disabled") throw new AppError("Configure payments before reconciling a checkout.",503,"CONFIG");
  if(mode==="demo"&&charge.status==="issue")throw new AppError("Review the recorded synthetic payment and refund evidence.",409,"PAYMENT");
  const attempt=must(await db.from("app_checkout_attempts").select("parameters,started_at,submissions").eq("payment_id",charge.id).maybeSingle()) as CheckoutAttempt|null;
  if(charge.status==="open"&&(mode==="demo" || !sessionId&&!charge.provider_checkout&&!attempt&&charge.checkout_tracked)) {
    return {status:must(await db.rpc("app_close_unsubmitted_checkout",{p_actor:profile.id,p_record:record.id,p_payment:charge.id,p_demo:mode==="demo"}))};
  }
  const stripe=stripeClient();
  const known=charge.provider_checkout??sessionId;
  let session=known?await stripe.checkout.sessions.retrieve(known):attempt&&charge.status==="open"?
    await createCheckoutSession(stripe,charge,first(must(await db.rpc("app_prepare_checkout",{p_payment:charge.id,p_parameters:attempt.parameters}))) as CheckoutAttempt):null;
  if(!session) throw new AppError("Find the checkout in Stripe and enter its session ID to verify it.",409,"PAYMENT");
  await saveCheckoutSession(charge,session);
  if(charge.status==="issue") {
    const intentId=identifier(session.payment_intent);
    if(!intentId||session.payment_status!=="paid") throw new AppError("This payment needs further provider review.",409,"PAYMENT");
    const intent=await stripe.paymentIntents.retrieve(intentId);
    const chargeId=identifier(intent.latest_charge);
    if(!chargeId)throw new AppError("The provider payment evidence is incomplete.",409,"PAYMENT");
    const receipt=await stripe.charges.retrieve(chargeId);
    if(identifier(receipt.payment_intent)!==intentId||receipt.currency!==intent.currency||
      !receipt.paid||intent.amount_received<=0||receipt.amount_refunded!==intent.amount_received) {
      throw new AppError("This payment needs a verified full provider refund before reopening collection.",409,"PAYMENT");
    }
    return {status:must(await db.rpc("app_resolve_refunded_issue",{p_actor:profile.id,p_payment:charge.id,p_checkout:session.id,
      p_intent:intentId,p_received:intent.amount_received,p_currency:intent.currency,p_refunded:receipt.amount_refunded}))};
  }
  if(session.status==="open"&&session.payment_status==="unpaid") {
    try {session=await stripe.checkout.sessions.expire(session.id);}
    catch {session=await stripe.checkout.sessions.retrieve(session.id);}
  }
  if(session.payment_status==="paid"||session.status==="expired"&&session.payment_status==="unpaid") {
    const category=session.payment_status==="paid"?"paid":"expired";
    return {status:await applyPaymentEvent("checkout-review:"+session.id+":"+category,{
      payment:charge.id,category,amount:session.amount_total??0,currency:session.currency??"",
      checkout:session.id,intent:identifier(session.payment_intent),subscription:identifier(session.subscription),timestamp:0,
    })};
  }
  throw new AppError("Stripe has not confirmed payment or expiration. This checkout remains under review.",409,"PAYMENT");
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
    if (!payment || !uuid.safeParse(payment).success || (event.type !== "checkout.session.expired" && session.payment_status !== "paid")) return "ignored";
    const linked=must(await db.from("app_payments").select("record_id").eq("id",payment).maybeSingle());
    if(linked&&session.metadata?.record_id!==linked.record_id) {
      return must(await db.rpc("app_note_payment_link_issue",{p_event:event.id,p_payment:payment,p_checkout:session.id,
        p_intent:identifier(session.payment_intent),p_amount:session.amount_total??0,p_currency:session.currency??""})) as string;
    }
    return applyPaymentEvent(event.id,{
      payment,category:event.type === "checkout.session.expired" ? "expired" : "paid",
      amount:session.amount_total ?? 0,currency:session.currency ?? "",checkout:session.id,
      intent:identifier(session.payment_intent),subscription:identifier(session.subscription),timestamp:event.created ?? 0,
    });
  }
  if(event.type==="refund.created"||event.type==="refund.updated"||event.type==="refund.failed") {
    if(integrationsMode()!=="live")return "ignored";
    const refund=event.data.object;
    const request=refund.metadata?.operation_id;
    if(!request||!uuid.safeParse(request).success)return "ignored";
    const operation=must(await db.from("app_refund_requests").select("*").eq("id",request).maybeSingle()) as (RefundRequest&{payment_id:string})|null;
    if(!operation)return "ignored";
    const charge=first(must(await db.from("app_payments").select("*").eq("id",operation.payment_id).maybeSingle())) as Charge;
    if(operation.status==="settled")return "duplicate";
    return (await finishProviderRefund(stripeClient(),charge,operation,refund)).status;
  }
  if (event.type === "charge.refunded") {
    const charge=event.data.object;
    const intent=identifier(charge.payment_intent);
    if(!intent) return "ignored";
    return must(await db.rpc("app_observe_stripe_refund",{p_event_id:event.id,p_intent:intent,
      p_amount:charge.amount_refunded,p_currency:charge.currency})) as string;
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
      metadata:{payment_id:payment.id,record_id:row.id}}},
  });
  const signature = stripeClient().webhooks.generateTestHeaderString({payload:raw,secret:webhookSecret()});
  return {result:await handleStripeWebhook(raw,signature)};
}

type RefundRequest={id:string;amount:number;baseline_refunded:number;status:string;created_at:string;provider_refund_id:string|null};

export async function readRefundAttempt(profile:Profile,id:string,paymentId:string,requestId:string) {
  assertManager(profile);
  const db=admin();
  assertReader(profile,await recordById(db,id));
  first(must(await db.from("app_payments").select("id").eq("id",paymentId).eq("record_id",id).maybeSingle()));
  const attempt=must(await db.from("app_refund_requests").select("id,requested_amount,status")
    .eq("id",requestId).eq("payment_id",paymentId).maybeSingle());
  return {attempt};
}


export async function refundPayment(record: AppRecord,paymentId:string,requestId:string,requested:number|undefined,profile:Profile) {
  assertManager(profile);
  assertReader(profile,record);
  const db=admin();
  const mode=integrationsMode();
  if(mode==="disabled") throw new AppError("Payments are disabled.",503);
  const operation=first(must(await db.rpc("app_begin_refund",{p_actor:profile.id,p_record:record.id,p_payment:paymentId,
    p_request:requestId,p_requested:requested??null}))) as RefundRequest;
  if(operation.status==="settled") return {status:"refunded"};
  if(operation.status==="failed") return {status:"failed"};
  const charge=first(must(await db.from("app_payments").select("*").eq("id",paymentId).eq("record_id",record.id).single())) as Charge;
  if(mode==="demo") {
    const observed=operation.baseline_refunded+operation.amount;
    must(await db.rpc("app_observe_stripe_refund",{p_event_id:"evt_refund_"+operation.id,
      p_intent:charge.provider_intent,p_amount:observed,p_currency:charge.currency}));
    return {status:must(await db.rpc("app_confirm_refund",{p_request:operation.id,p_refund:"re_demo_"+operation.id,
      p_intent:charge.provider_intent,p_amount:operation.amount,p_observed:observed}))};
  }
  const stripe=stripeClient();
  let refund:Stripe.Refund|undefined;
  let submissions:number|null=null;
  try {
    if(operation.provider_refund_id) refund=await stripe.refunds.retrieve(operation.provider_refund_id);
    else if(Date.now()-Date.parse(operation.created_at)<retryWindow) {
      submissions=must(await db.rpc("app_reserve_refund_submission",{p_request:operation.id})) as number|null;
      if(submissions===null)throw new AppError("Refresh the refund before submitting it again.",409,"PAYMENT");
      refund=await stripe.refunds.create({payment_intent:charge.provider_intent!,amount:operation.amount,
        metadata:{operation_id:operation.id}},{idempotencyKey:"cybergenie-refund-"+operation.id});
    } else {
      for await(const candidate of stripe.refunds.list({payment_intent:charge.provider_intent!,limit:100})) {
        if(candidate.metadata?.operation_id===operation.id){refund=candidate;break;}
      }
    }
  } catch(error) {
    if(submissions===1&&error instanceof Stripe.errors.StripeInvalidRequestError&&error.statusCode===400&&
      error.code?.startsWith("parameter_")&&must(await db.rpc("app_close_rejected_refund",{p_request:operation.id})))return {status:"failed"};
    if(error instanceof AppError)throw error;
    throw new AppError("Stripe could not confirm this refund. Retry the same refund request for reconciliation.",502,"PROVIDER");
  }
  if(!refund)throw new AppError("Verify the existing refund in Stripe before starting another refund.",409,"PAYMENT");
  return finishProviderRefund(stripe,charge,operation,refund);
}

async function finishProviderRefund(stripe:Stripe,charge:Charge,operation:RefundRequest,refund:Stripe.Refund) {
  const db=admin();
  if(!refund || refund.metadata?.operation_id!==operation.id || identifier(refund.payment_intent)!==charge.provider_intent || refund.amount!==operation.amount)
    throw new AppError("Verify the existing refund in Stripe before starting another refund.",409,"PAYMENT");
  const failed=refund.status==="failed"||refund.status==="canceled";
  must(await db.from("app_refund_requests").update({provider_refund_id:refund.id,status:failed?"failed":"submitted"})
    .eq("id",operation.id).in("status",["pending","submitted"]).or("provider_refund_id.is.null,provider_refund_id.eq."+refund.id));
  if(failed) return {status:"failed"};
  const providerCharge=identifier(refund.charge);
  if(refund.status==="succeeded"&&providerCharge) {
    const received=await stripe.charges.retrieve(providerCharge);
    if(identifier(received.payment_intent)!==charge.provider_intent)throw new AppError("Verify the provider refund linkage.",409,"PAYMENT");
    must(await db.rpc("app_observe_stripe_refund",{p_event_id:"refund-check:"+refund.id+":"+received.amount_refunded,
      p_intent:charge.provider_intent,p_amount:received.amount_refunded,p_currency:received.currency}));
    return {status:must(await db.rpc("app_confirm_refund",{p_request:operation.id,p_refund:refund.id,p_intent:charge.provider_intent,
      p_amount:operation.amount,p_observed:received.amount_refunded}))};
  }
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
