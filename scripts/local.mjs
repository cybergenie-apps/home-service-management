import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";

const ci = process.argv.includes("--ci");
const envPath = ".env.local";
if (existsSync(envPath)) {
  const text = readFileSync(envPath,"utf8");
  if (!/(^|\n)INTEGRATIONS_MODE=demo(?:\r?\n|$)/.test(text) ||
    !/(^|\n)NEXT_PUBLIC_SUPABASE_URL=http:\/\/(127\.0\.0\.1|localhost):/.test(text)) {
    throw new Error("Move your existing hosted .env.local before setting up the local demo.");
  }
}

const executable = resolve("node_modules",".bin",process.platform === "win32" ? "supabase.cmd" : "supabase");
const redact = (text) => text.replace(/eyJ[\w.-]{30,}|sb_(?:secret|publishable)_[\w.-]+|postgres(?:ql)?:\/\/\S+/g,"[redacted]");
function cli(args) {
  const result = spawnSync(executable,args,{encoding:"utf8",maxBuffer:4*1024*1024,
    env:{...process.env,SUPABASE_INTERNAL_IMAGE_REGISTRY:process.env.SUPABASE_INTERNAL_IMAGE_REGISTRY || "ghcr.io"}});
  if (result.status !== 0) throw new Error(redact((result.stderr || result.stdout || result.error?.message || "Supabase CLI failed.").slice(-4300)));
  return result.stdout;
}

console.log("Starting local Supabase and initializing the v1 schema…");
const excluded = "studio,imgproxy,postgres-meta,realtime,edge-runtime,logflare,vector,supavisor";
cli(ci ? ["start","--exclude",excluded] : ["start"]);
console.log("Local services started. Reading the demo connection settings…");
const status = cli(["status","-o","env"]);
const values = Object.fromEntries(status.split(/\r?\n/).map((line) => line.match(/^([A-Z_]+)=["']?([^"']*)["']?$/)).filter(Boolean).map((match) => [match[1],match[2]]));
const api = values.API_URL ?? values.SUPABASE_URL;
const anon = values.PUBLISHABLE_KEY ?? values.ANON_KEY;
const service = values.SECRET_KEY ?? values.SERVICE_ROLE_KEY;
if (!api || !anon || !service) throw new Error("Could not find the local URL, publishable key, or service key in Supabase status.");
if (!["localhost","127.0.0.1"].includes(new URL(api).hostname)) throw new Error("The local demo requires a loopback Supabase URL.");

const token = () => randomBytes(32).toString("hex");
const current = existsSync(envPath) ? Object.fromEntries(readFileSync(envPath,"utf8").split(/\r?\n/).map((line) => {
  const breakAt = line.indexOf("="); return [line.slice(0,breakAt),line.slice(breakAt+1)];
})) : {};
const environment = {
  APP_URL:current.APP_URL || "http://127.0.0.1:3000",
  APP_TIMEZONE:"America/Los_Angeles",
  NEXT_PUBLIC_SUPABASE_URL:api,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:anon,
  SUPABASE_SERVICE_ROLE_KEY:service,
  APP_LINK_SECRET:current.APP_LINK_SECRET || token(),
  CRON_SECRET:current.CRON_SECRET || token(),
  STRIPE_WEBHOOK_SECRET:current.STRIPE_WEBHOOK_SECRET || "whsec_local_" + token(),
  TWILIO_ACCOUNT_SID:"AC" + "0".repeat(32),
  TWILIO_AUTH_TOKEN:token(),
  TWILIO_PHONE_NUMBER:"+14155550120",
  TWILIO_VOICE_FORWARD_TO:"+14155550121",
  GOOGLE_SIGN_IN_ENABLED:"false",
  INTEGRATIONS_MODE:"demo",
};
writeFileSync(envPath,Object.entries(environment).map(([key,value])=>key+"="+value).join("\n")+"\n",{mode:0o600});
const seed = spawnSync("npm",["run","demo:seed"],{stdio:"inherit",env:{...process.env,...environment},shell:process.platform==="win32"});
if (seed.status !== 0) process.exit(seed.status ?? 1);
console.log("Local demo ready. Use npm run dev and open " + environment.APP_URL + ".");
