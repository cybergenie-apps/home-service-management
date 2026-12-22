import { z } from "zod";
import { admin,first,must } from "./database";
import type { AppRecord,Profile } from "./model";
import { assertManager,assertReader,recordById } from "./records";
import { AppError,moneyCents,parse,uuid } from "./validation";

async function invoiceContext(profile:Profile,id:string) {
  assertManager(profile);
  const db=admin();
  const invoice=await recordById(db,id);
  assertReader(profile,invoice);
  if(invoice.kind!=="invoice"||!invoice.customer_id) throw new AppError("Choose an invoice with a customer.");
  return {db,invoice};
}

export async function listHomeCredits(profile:Profile,id:string) {
  const {db,invoice}=await invoiceContext(profile,id);
  const credits=must(await db.from("app_home_credits").select("id,amount,notes")
    .eq("customer_id",invoice.customer_id).is("reversed_at",null).limit(200))??[];
  const uses=credits.length?must(await db.from("app_home_credit_allocations")
    .select("id,credit_id,invoice_id,amount,reversed_at").in("credit_id",credits.map(row=>row.id)).limit(1000))??[]:[];
  const applied=must(await db.from("app_home_credit_allocations").select("id,credit_id,invoice_id,amount")
    .eq("invoice_id",invoice.id).is("reversed_at",null))??[];
  return {credits:credits.map(row=>({...row,available:row.amount-uses.filter(use=>use.credit_id===row.id && !use.reversed_at)
    .reduce((total,use)=>total+use.amount,0)})).filter(row=>row.available>0),
    applied};
}

export async function changeHomeCredit(profile:Profile,input:unknown) {
  const body=parse(z.object({id:uuid,request:uuid,reference:uuid,action:z.enum(["apply","reverse"]),
    amount:z.string().default("0"),reason:z.string().trim().max(400).default("")}),input);
  const {db,invoice}=await invoiceContext(profile,body.id);
  return first(must(await db.rpc("app_change_home_credit",{p_actor:profile.id,p_invoice:invoice.id,p_key:body.request,
    p_reference:body.reference,p_action:body.action,p_amount:moneyCents(body.amount),p_reason:body.reason})) as AppRecord|AppRecord[]);
}
