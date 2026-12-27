import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { cpSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";

const checkout = realpathSync(".");
const workdir = join(checkout,".supabase-demo");
const supabaseDir = join(workdir,"supabase");
// Supabase CLI caps the complete project ID at 40 characters when naming containers.
const projectPrefix = "home-demo-" + createHash("sha256").update(checkout).digest("hex").slice(0,12) + "-";
const corePorts = new Map([[54320,55320],[54321,55321],[54322,55322],[54323,55323],[54324,55324]]);
const apiPort = corePorts.get(54321);
const postgresPort = corePorts.get(54322);
const analyticsPort = 55327;
const inspectorPort = 55328;
const databasePorts = [...corePorts.values(),analyticsPort,inspectorPort];
const projectDeclaration = /^[ \t]*project_id[ \t]*=[ \t]*"([^"\r\n]+)"[ \t]*(?:#[^\r\n]*)?\r?$/m;
const portDeclaration = /^([ \t]*(?:shadow_)?port[ \t]*=[ \t]*)(5432[0-4])([ \t]*(?:#[^\r\n]*)?\r?)$/gm;
export const demoPort = 3000;
const envFile = ".env.local";
const connectionFile = join(workdir,"connection.sha256");
const fixed = {
  APP_URL:"http://127.0.0.1:" + demoPort,
  APP_TIMEZONE:"America/Los_Angeles",
  NEXT_PUBLIC_SUPABASE_URL:"http://127.0.0.1:" + apiPort,
  INTEGRATIONS_MODE:"demo",
  GOOGLE_SIGN_IN_ENABLED:"false",
  TWILIO_ACCOUNT_SID:"AC" + "0".repeat(32),
  TWILIO_PHONE_NUMBER:"+14155550120",
  TWILIO_VOICE_FORWARD_TO:"+14155550121",
};
const secretNames = ["APP_LINK_SECRET","CRON_SECRET","STRIPE_WEBHOOK_SECRET","TWILIO_AUTH_TOKEN"];
const connectionNames = ["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY","SUPABASE_SERVICE_ROLE_KEY"];
const requiredNames = ["DEMO_PROJECT_ID",...secretNames,...connectionNames];
const knownNames = new Set([...Object.keys(fixed),...requiredNames]);
const isolatedName = /^(?:APP_|NEXT_PUBLIC_SUPABASE_|SUPABASE_|STRIPE_|TWILIO_|RESEND_|DEMO_PROJECT_ID$|CRON_SECRET$|INTEGRATIONS_MODE$|GOOGLE_SIGN_IN_ENABLED$|VERCEL_ENV$)/;
const proxyName = /^(?:https?|all)_proxy$/i;
const imageRegistry = "SUPABASE_INTERNAL_IMAGE_REGISTRY";
const connectionError = "The demo credentials disagree with this checkout's verified Supabase connection. Move the demo .env.local aside and retry node scripts/local.mjs.";
const connectionChanged = "The demo credentials disagree with the saved Supabase connection. Run npm run demo:stop, then set up a fresh demo checkout.";

function connectionHash(settings) {
  const identity = [settings.DEMO_PROJECT_ID,...connectionNames.map(key => settings[key])];
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex");
}

function savedConnectionHash() {
  if (!lstatSync(workdir,{throwIfNoEntry:false})?.isDirectory()) return;
  const file = lstatSync(connectionFile,{throwIfNoEntry:false});
  if (file && !file.isFile()) throw new Error("The demo workspace contains an unexpected connection file.");
  if (file) return readFileSync(connectionFile,"utf8");
}

export function readDemoSettings(optional = false) {
  const file = lstatSync(envFile,{throwIfNoEntry:false});
  const configError = "Move any existing .env.local aside and run node scripts/local.mjs from a clean shell.";
  if (file ? !file.isFile() : !optional) throw new Error(configError);
  const settings = file ? parseEnv(readFileSync(envFile,"utf8")) : {};
  if (file && (Object.keys(settings).some(key => !knownNames.has(key)) ||
    Object.entries(fixed).some(([key,value]) => settings[key] !== value) ||
    requiredNames.some(key => !settings[key]))) throw new Error(configError);
  if (file && savedConnectionHash() !== connectionHash(settings)) throw new Error(connectionError);
  for (const [key,value] of Object.entries(process.env)) {
    if ((key !== imageRegistry && isolatedName.test(key) && value !== settings[key]) || (value && proxyName.test(key))) {
      throw new Error("Unset " + key + " before running demo commands in this checkout.");
    }
  }
  return settings;
}

function localRuntime() {
  const runtimeError = "Select and start a local Docker-compatible runtime with a single local endpoint before running the demo.";
  const host = process.env.DOCKER_HOST;
  if (host && !host.startsWith("unix:///")) throw new Error(runtimeError);
  const options = {encoding:"utf8"};
  const docker = spawnSync("docker",["context","inspect","--format","{{.Endpoints.docker.Host}}"],options);
  if (!docker.error || docker.error.code !== "ENOENT") {
    const endpoint = docker.stdout?.trim();
    if (docker.status === 0 && endpoint?.startsWith("unix:///") && (!host || host === endpoint)) {
      return {command:"docker",env:{DOCKER_HOST:endpoint,DOCKER_CONTEXT:"",CONTAINER_HOST:"",CONTAINER_CONNECTION:""}};
    }
  } else {
    const podman = spawnSync("podman",["system","connection","list","--format","json"],options);
    if (podman.status === 0) {
      let connections;
      try { connections = JSON.parse(podman.stdout) ?? []; } catch { connections = null; }
      if (Array.isArray(connections)) {
        const connection = process.env.CONTAINER_CONNECTION;
        const selected = connections.find(item => connection ? item.Name === connection : item.Default);
        const endpoint = process.env.CONTAINER_HOST || host || selected?.URI;
        if (endpoint?.startsWith("unix:///") && (!host || host === endpoint) && (!connection || selected?.URI === endpoint)) {
          return {command:"podman",env:{DOCKER_HOST:endpoint,DOCKER_CONTEXT:"",CONTAINER_HOST:endpoint,CONTAINER_CONNECTION:""}};
        }
      }
    }
  }
  throw new Error(runtimeError);
}

export function openDemoStack({prepare = false, projectId:expectedProject, stopping = false} = {}) {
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
  const path = join(supabaseDir,"config.toml");
  const file = lstatSync(path,{throwIfNoEntry:false});
  const configError = "The demo workspace configuration does not match this checkout.";
  if (file && !file.isFile()) throw new Error(configError);
  if (!file && !prepare) throw new Error("Run node scripts/local.mjs to create this checkout's demo configuration.");
  const current = file ? readFileSync(path,"utf8") : "";
  const [currentHeader] = current.split(/^[ \t]*\[/m,1);
  const projectId = file ? projectDeclaration.exec(currentHeader)?.[1] : projectPrefix + randomBytes(8).toString("hex");
  if (!projectId?.startsWith(projectPrefix) || !/^[0-9a-f]{16}$/.test(projectId.slice(projectPrefix.length))) {
    throw new Error(configError);
  }
  if (expectedProject && expectedProject !== projectId) throw new Error(connectionError);
  if (stopping) return {runtime,projectId};
  const template = readFileSync("supabase/config.toml","utf8");
  const [header] = template.split(/^[ \t]*\[/m,1);
  const matchedPorts = [...template.matchAll(portDeclaration)].map(match => match[2]);
  if (!projectDeclaration.test(header) || matchedPorts.length !== corePorts.size ||
    new Set(matchedPorts).size !== corePorts.size) {
    throw new Error("The Supabase configuration template lacks the expected demo project or ports.");
  }
  const config = template.replace(projectDeclaration,'project_id = "' + projectId + '"')
    .replace(portDeclaration,(_,prefix,port,suffix) => prefix + corePorts.get(Number(port)) + suffix) +
    "\n[analytics]\nport = " + analyticsPort + "\n\n[edge_runtime]\ninspector_port = " + inspectorPort + "\n";
  if (!file) writeFileSync(path,config,{flag:"wx",mode:0o600});
  else if (current !== config) throw new Error(configError);
  return {runtime,projectId};
}

export function syncDemoMigrations() {
  const source = "supabase/migrations";
  const migrations = join(supabaseDir,"migrations");
  const directory = lstatSync(migrations,{throwIfNoEntry:false});
  const migrationError = "Unexpected files in the demo migration directory.";
  if (directory && !directory.isDirectory()) throw new Error(migrationError);
  if (!lstatSync(source,{throwIfNoEntry:false})?.isDirectory()) throw new Error("The checkout's Supabase migrations directory is missing or invalid.");
  const existing = directory ? readdirSync(migrations,{withFileTypes:true}) : [];
  const current = readdirSync(source,{withFileTypes:true});
  if ([...existing,...current].some(entry => !entry.isFile())) throw new Error(migrationError);
  const names = new Set(current.map(entry => entry.name));
  cpSync(source,migrations,{recursive:true});
  for (const entry of existing) {
    if (!names.has(entry.name)) rmSync(join(migrations,entry.name),{force:true});
  }
}

function runtimeEnv(runtime) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !isolatedName.test(key) && !proxyName.test(key)));
  return {...env,...runtime.env,[imageRegistry]:process.env[imageRegistry] || "ghcr.io"};
}

export function runSupabase({runtime}, args, optional = false) {
  const executable = resolve("node_modules/.bin",process.platform === "win32" ? "supabase.cmd" : "supabase");
  const result = spawnSync(executable,["--workdir",workdir,...args],{
    cwd:workdir,encoding:"utf8",maxBuffer:4*1024*1024,
    env:runtimeEnv(runtime),
  });
  if (result.status === 0) return result.stdout;
  if (optional) return undefined;
  const details = (result.stderr || result.error?.message || "").replace(
    /eyJ[\w.-]{30,}|sb_(?:secret|publishable)_[\w.-]+|postgres(?:ql)?:\/\/\S+/g,"[redacted]",
  ).slice(-1800);
  throw new Error("Local Supabase " + args[0] + " failed. Check the demo runtime and ports. " + details);
}

export function stackSettings({runtime,projectId}, optional = false) {
  const output = runSupabase({runtime},["status","-o","env"],optional);
  if (output === undefined) return;
  const values = parseEnv(output);
  const api = values.API_URL ?? values.SUPABASE_URL;
  const db = URL.canParse(values.DB_URL ?? "") ? new URL(values.DB_URL) : null;
  const publicKey = values.PUBLISHABLE_KEY ?? values.ANON_KEY;
  const serviceKey = values.SECRET_KEY ?? values.SERVICE_ROLE_KEY;
  const ownsPort = (name,port) => {
    const binding = spawnSync(runtime.command,["port","supabase_" + name + "_" + projectId],{
      encoding:"utf8",env:runtimeEnv(runtime),
    });
    return binding.status === 0 && binding.stdout.split(/\r?\n/).some(line =>
      line.endsWith(" -> 127.0.0.1:" + port) || line.endsWith(" -> 0.0.0.0:" + port));
  };
  if (![fixed.NEXT_PUBLIC_SUPABASE_URL,"http://localhost:" + apiPort].includes(api) || !publicKey || !serviceKey ||
    !db || !["127.0.0.1","localhost"].includes(db.hostname) || db.port !== String(postgresPort) ||
    !ownsPort("kong",apiPort) || !ownsPort("db",postgresPort)) {
    throw new Error("Supabase status does not match the owned demo services. Run npm run demo:stop and set up the demo again.");
  }
  return {DEMO_PROJECT_ID:projectId,NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:publicKey,SUPABASE_SERVICE_ROLE_KEY:serviceKey};
}

export function verifySettings(settings, connection) {
  const saved = savedConnectionHash();
  if (saved !== undefined && saved !== connectionHash(connection)) throw new Error(connectionChanged);
  if (settings.DEMO_PROJECT_ID && Object.entries(connection).some(([key,value]) => settings[key] !== value)) {
    throw new Error(connectionError);
  }
  return {...settings,...fixed,...connection};
}

export function writeDemoSettings(connection) {
  const secrets = Object.fromEntries(secretNames.map(key => [key,
    (key === "STRIPE_WEBHOOK_SECRET" ? "whsec_local_" : "") + randomBytes(32).toString("hex"),
  ]));
  const settings = {...fixed,...connection,...secrets};
  const hash = connectionHash(settings);
  const saved = savedConnectionHash();
  if (saved === undefined) writeFileSync(connectionFile,hash,{flag:"wx",mode:0o600});
  else if (saved !== hash) throw new Error(connectionChanged);
  writeFileSync(envFile,Object.entries(settings).map(([key,value]) => key+"="+value+"\n").join(""),{flag:"wx",mode:0o600});
  return settings;
}

export function assertDemoPortsFree() {
  return Promise.all(databasePorts.map(port => new Promise((accept,reject) => {
    const listener = createServer();
    listener.once("error",() => reject(new Error("Demo port " + port + " is unavailable. Stop the service using it and retry.")));
    listener.listen(port,() => listener.close(accept));
  })));
}
