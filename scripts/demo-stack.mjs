import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { cpSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";

const checkout = realpathSync(".");
const workdir = join(checkout,".supabase-demo");
const supabaseDir = join(workdir,"supabase");
const projectId = "home-service-demo-" + createHash("sha256").update(checkout).digest("hex").slice(0,16);
const databasePorts = [55320,55321,55322,55323,55324,55327,55328];
export const demoPort = 3000;
const envFile = ".env.local";
const fixed = {
  DEMO_PROJECT_ID:projectId,
  APP_URL:"http://127.0.0.1:" + demoPort,
  APP_TIMEZONE:"America/Los_Angeles",
  NEXT_PUBLIC_SUPABASE_URL:"http://127.0.0.1:55321",
  INTEGRATIONS_MODE:"demo",
  GOOGLE_SIGN_IN_ENABLED:"false",
  TWILIO_ACCOUNT_SID:"AC" + "0".repeat(32),
  TWILIO_PHONE_NUMBER:"+14155550120",
  TWILIO_VOICE_FORWARD_TO:"+14155550121",
};
const secretNames = ["APP_LINK_SECRET","CRON_SECRET","STRIPE_WEBHOOK_SECRET","TWILIO_AUTH_TOKEN"];
const connectionNames = ["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY","SUPABASE_SERVICE_ROLE_KEY"];
const requiredNames = [...secretNames,...connectionNames];
const knownNames = new Set([...Object.keys(fixed),...requiredNames]);
const isolatedName = /^(?:APP_|NEXT_PUBLIC_SUPABASE_|SUPABASE_|STRIPE_|TWILIO_|RESEND_|DEMO_PROJECT_ID$|CRON_SECRET$|INTEGRATIONS_MODE$|GOOGLE_SIGN_IN_ENABLED$|VERCEL_ENV$)/;
const imageRegistry = "SUPABASE_INTERNAL_IMAGE_REGISTRY";

export function readDemoSettings(optional = false) {
  const file = lstatSync(envFile,{throwIfNoEntry:false});
  const configError = "Move any existing .env.local aside and run node scripts/local.mjs from a clean shell.";
  if (file ? !file.isFile() : !optional) throw new Error(configError);
  const settings = file ? parseEnv(readFileSync(envFile,"utf8")) : {};
  if (file && (Object.keys(settings).some(key => !knownNames.has(key)) ||
    Object.entries(fixed).some(([key,value]) => settings[key] !== value) ||
    requiredNames.some(key => !settings[key]))) throw new Error(configError);
  for (const [key,value] of Object.entries(process.env)) {
    if (key !== imageRegistry && isolatedName.test(key) && value !== settings[key]) {
      throw new Error("Unset " + key + " before running demo commands in this checkout.");
    }
  }
  return settings;
}

function localRuntime() {
  const options = {encoding:"utf8"};
  const docker = spawnSync("docker",["context","inspect","--format","{{.Endpoints.docker.Host}}"],options);
  if (!docker.error || docker.error.code !== "ENOENT") {
    if (docker.status === 0 && docker.stdout.trim().startsWith("unix:///") &&
      (!process.env.DOCKER_HOST || process.env.DOCKER_HOST.startsWith("unix:///"))) return "docker";
  } else {
    const podman = spawnSync("podman",["system","connection","list","--format","json"],options);
    if (podman.status === 0) {
      let connections;
      try { connections = JSON.parse(podman.stdout) ?? []; } catch { connections = null; }
      if (Array.isArray(connections)) {
        const selected = connections.find(item => process.env.CONTAINER_CONNECTION ?
          item.Name === process.env.CONTAINER_CONNECTION : item.Default);
        const addresses = [process.env.CONTAINER_HOST,selected?.URI].filter(Boolean);
        if ((!process.env.CONTAINER_CONNECTION || selected) && addresses.every(address =>
          address.startsWith("unix:///") || /^ssh:\/\/(?:[^/@]+@)?(?:127\.0\.0\.1|localhost):\d+(?:\/|$)/.test(address))) return "podman";
      }
    }
  }
  throw new Error("Select and start a local Docker-compatible runtime before running the demo.");
}

export function openDemoStack(prepare = false) {
  const runtime = localRuntime();
  for (const dir of [workdir,supabaseDir]) {
    if (prepare && !lstatSync(dir,{throwIfNoEntry:false})) mkdirSync(dir,{mode:0o700});
    if (!lstatSync(dir,{throwIfNoEntry:false})?.isDirectory()) {
      throw new Error("Run node scripts/local.mjs to create this checkout's demo workspace.");
    }
    if (readdirSync(dir).some(name => name.startsWith(".env"))) throw new Error("Remove unexpected environment files from the demo workspace.");
  }
  if (["config.json","config.jsonc",".temp/project-ref"].some(name => lstatSync(join(supabaseDir,name),{throwIfNoEntry:false}))) {
    throw new Error("The demo workspace contains an alternate configuration or a linked project.");
  }
  const config = readFileSync("supabase/config.toml","utf8")
    .replace(/^project_id = "[^"]+"$/m,'project_id = "' + projectId + '"')
    .replace(/^((?:shadow_)?port = )5432([0-4])$/gm,(_,prefix,digit) => prefix + "5532" + digit) +
    "\n[analytics]\nport = 55327\n\n[edge_runtime]\ninspector_port = 55328\n";
  const path = join(supabaseDir,"config.toml");
  if (prepare && !lstatSync(path,{throwIfNoEntry:false})) writeFileSync(path,config,{flag:"wx",mode:0o600});
  if (!lstatSync(path,{throwIfNoEntry:false})?.isFile() || readFileSync(path,"utf8") !== config) {
    throw new Error("The demo workspace configuration does not match this checkout.");
  }
  if (prepare) {
    const migrations = join(supabaseDir,"migrations");
    const existing = lstatSync(migrations,{throwIfNoEntry:false});
    if (existing && (!existing.isDirectory() || readdirSync(migrations,{withFileTypes:true}).some(entry => !entry.isFile()))) {
      throw new Error("Unexpected files in the demo migration directory.");
    }
    cpSync("supabase/migrations",migrations,{recursive:true});
  }
  return runtime;
}

export function runSupabase(args, optional = false) {
  const executable = resolve("node_modules/.bin",process.platform === "win32" ? "supabase.cmd" : "supabase");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !isolatedName.test(key)));
  const result = spawnSync(executable,["--workdir",workdir,...args],{
    cwd:workdir,encoding:"utf8",maxBuffer:4*1024*1024,
    env:{...env,[imageRegistry]:process.env[imageRegistry] || "ghcr.io"},
  });
  if (result.status === 0) return result.stdout;
  if (optional) return undefined;
  const details = (result.stderr || result.error?.message || "").replace(
    /eyJ[\w.-]{30,}|sb_(?:secret|publishable)_[\w.-]+|postgres(?:ql)?:\/\/\S+/g,"[redacted]",
  ).slice(-1800);
  throw new Error("Local Supabase " + args[0] + " failed. Check the demo runtime and ports. " + details);
}

export function stackSettings(runtime, optional = false) {
  const output = runSupabase(["status","-o","env"],optional);
  if (output === undefined) return;
  const values = parseEnv(output);
  const api = values.API_URL ?? values.SUPABASE_URL;
  const db = URL.canParse(values.DB_URL ?? "") ? new URL(values.DB_URL) : null;
  const publicKey = values.PUBLISHABLE_KEY ?? values.ANON_KEY;
  const serviceKey = values.SECRET_KEY ?? values.SERVICE_ROLE_KEY;
  const ownsPort = (name,port) => {
    const binding = spawnSync(runtime,["port","supabase_" + name + "_" + projectId],{encoding:"utf8"});
    return binding.status === 0 && binding.stdout.split(/\r?\n/).some(line =>
      line.endsWith(" -> 127.0.0.1:" + port) || line.endsWith(" -> 0.0.0.0:" + port));
  };
  if (!/^http:\/\/(?:127\.0\.0\.1|localhost):55321$/.test(api ?? "") || !publicKey || !serviceKey ||
    !db || !["127.0.0.1","localhost"].includes(db.hostname) || db.port !== "55322" ||
    !ownsPort("kong",55321) || !ownsPort("db",55322)) {
    throw new Error("Supabase status does not match the owned demo services. Run npm run demo:stop and set up the demo again.");
  }
  return {NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:publicKey,SUPABASE_SERVICE_ROLE_KEY:serviceKey};
}

export function verifySettings(settings, connection) {
  if (settings.DEMO_PROJECT_ID && Object.entries(connection).some(([key,value]) => settings[key] !== value)) {
    throw new Error("The demo credentials disagree with this checkout's local Supabase status.");
  }
  return {...settings,...fixed,...connection};
}

export function writeDemoSettings(connection) {
  const secrets = Object.fromEntries(secretNames.map(key => [key,
    (key === "STRIPE_WEBHOOK_SECRET" ? "whsec_local_" : "") + randomBytes(32).toString("hex"),
  ]));
  const settings = {...fixed,...connection,...secrets};
  writeFileSync(envFile,Object.entries(settings).map(([key,value]) => key+"="+value+"\n").join(""),{flag:"wx",mode:0o600});
  return settings;
}

export function assertDemoPortsFree(ports = databasePorts) {
  return Promise.all(ports.map(port => new Promise((accept,reject) => {
    const listener = createServer();
    listener.once("error",() => reject(new Error("Demo port " + port + " is unavailable. Stop the service using it and retry.")));
    listener.listen(port,"127.0.0.1",() => listener.close(accept));
  })));
}
