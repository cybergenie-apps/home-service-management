import { spawnSync } from "node:child_process";
import {
  assertDemoPortsFree, openDemoStack, readDemoSettings, runSupabase, stackSettings,
  syncDemoMigrations, verifySettings, writeDemoSettings,
} from "./demo-stack.mjs";

async function run(command) {
  if (command === "stop") {
    openDemoStack();
    runSupabase(["stop"]);
    console.log("Stopped this checkout's demo stack.");
    return;
  }
  const starting = command !== "reset";
  const settings = readDemoSettings(starting);
  const stack = openDemoStack({prepare:starting,projectId:settings.DEMO_PROJECT_ID});
  const running = stackSettings(stack,starting);
  if (running) verifySettings(settings,running);
  else await assertDemoPortsFree();
  syncDemoMigrations();
  if (!starting) {
    runSupabase(["db","reset","--local"]);
    console.log("Reset this checkout's demo database. Run npm run demo:seed to add the fictional data.");
    return;
  }
  const excluded = "studio,imgproxy,postgres-meta,realtime,edge-runtime,logflare,vector,supavisor";
  runSupabase(command === "--ci" ? ["start","--exclude",excluded] : ["start"]);
  const connection = stackSettings(stack);
  const environment = settings.DEMO_PROJECT_ID ? verifySettings(settings,connection) : writeDemoSettings(connection);
  if (command !== "start") {
    const seed = spawnSync("npm",["run","demo:seed"],{stdio:"inherit",env:{...process.env,...environment}});
    if (seed.status !== 0) throw new Error("The demo seed failed. Check the local services and retry npm run demo:seed.");
  }
  console.log(command === "start" ?
    "Local demo database ready. Run npm run demo:seed to add the fictional data." :
    "Local demo ready. Open " + environment.APP_URL + " after starting the dev server.");
}

const [command = "setup",...extra] = process.argv.slice(2);
try {
  if (extra.length || !["setup","--ci","start","reset","stop"].includes(command)) throw new Error("Unknown demo command or argument.");
  await run(command);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
