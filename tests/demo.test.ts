import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";

const setup = resolve("scripts/local.mjs");
const platform = {skip:process.platform === "win32"};
const tsxLoader = import.meta.resolve("tsx");

function fixture(t:TestContext,runtime = "docker") {
  const root = mkdtempSync(join(tmpdir(),"home-service-demo-test-"));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const bin = join(root,"node_modules/.bin");
  const dir = join(root,".supabase-demo");
  const config = join(root,"supabase/config.toml");
  const calls = join(root,"calls.jsonl");
  mkdirSync(bin,{recursive:true});
  mkdirSync(join(root,"supabase/migrations"),{recursive:true});
  copyFileSync(resolve("supabase/config.toml"),config);
  writeFileSync(join(root,"supabase/migrations/20261226000000_fixture.sql"),"-- synthetic migration\n");
  function executable(name:string,body:string) {
    const path = join(bin,name);
    writeFileSync(path,"#!/usr/bin/env node\n"+body);
    chmodSync(path,0o700);
  }
  executable("supabase",`
    const fs = require("node:fs");
    const args = process.argv.slice(2);
    const migrations = args.includes("reset") ? fs.readdirSync("supabase/migrations") : undefined;
    fs.appendFileSync(process.env.DEMO_TEST_CALLS, JSON.stringify({
      cwd:process.cwd(),args,migrations,host:process.env.DOCKER_HOST,context:process.env.DOCKER_CONTEXT,
      containerHost:process.env.CONTAINER_HOST,
    }) + "\\n");
    if (args.includes("status")) {
      if (process.env.DEMO_TEST_STOPPED === "1") process.exit(1);
      console.log('API_URL="http://127.0.0.1:55321"');
      console.log('DB_URL="postgresql://localhost:55322/postgres"');
      console.log('PUBLISHABLE_KEY="fixture-publishable"');
      console.log('SECRET_KEY="' + (process.env.DEMO_TEST_KEY || "fixture-service") + '"');
    }
  `);
  executable(runtime,`
    const [command,name] = process.argv.slice(2);
    if (command === "port") {
      const config = require("node:fs").readFileSync(".supabase-demo/supabase/config.toml","utf8");
      const project = /^project_id = "([^"]+)"$/m.exec(config)[1].slice(0,40);
      if (name !== "supabase_kong_" + project && name !== "supabase_db_" + project) process.exit(1);
      if (process.env.DEMO_TEST_PORT_HOST && process.env.CONTAINER_HOST !== process.env.DEMO_TEST_PORT_HOST) process.exit(1);
      console.log(name.startsWith("supabase_kong_") ? "8000/tcp -> 0.0.0.0:55321" : "5432/tcp -> 0.0.0.0:55322");
    } else if (command === "system") {
      console.log(JSON.stringify([{URI:"unix:///tmp/demo-test-podman.sock",Default:true}]));
    } else {
      console.log(process.env.DEMO_TEST_DOCKER_ENDPOINT || "unix:///tmp/demo-test-docker.sock");
    }
  `);
  executable("npm","process.exitCode = 0;");
  const runNode = (args:string[], overrides:Record<string,string> = {}) => spawnSync(process.execPath,args,{
      cwd:root,encoding:"utf8",env:{
        PATH:[bin,dirname(process.execPath)].join(delimiter),
        HOME:root, NODE_ENV:"test", DEMO_TEST_CALLS:calls, ...overrides,
      },
  });
  return {
    root, dir, config, envFile:join(root,".env.local"), runNode,
    run:(args:string[],overrides?:Record<string,string>) => runNode([setup,...args],overrides),
    calls:():{cwd:string;args:string[];migrations?:string[];host?:string;context?:string;containerHost?:string}[] =>
      existsSync(calls) ? readFileSync(calls,"utf8").trim().split("\n").map(line => JSON.parse(line)) : [],
  };
}

test("setup gives each checkout a distinct Supabase project and uses its generated directory",platform,t => {
  const left = fixture(t);
  const right = fixture(t);
  const canonical = readFileSync(left.config,"utf8");
  const ids = [left,right].map(site => {
    const result = site.run(["start"]);
    assert.equal(result.status,0,result.stderr);
    const status = site.calls().find(call => call.args.includes("status"));
    assert.equal(status?.cwd,site.dir);
    assert.ok(status?.args.includes("--workdir") && status.args.includes(site.dir));
    assert.equal(readFileSync(site.config,"utf8"),canonical);
    assert.ok(existsSync(join(site.dir,"supabase/migrations/20261226000000_fixture.sql")));
    const generated = readFileSync(join(site.dir,"supabase/config.toml"),"utf8");
    assert.match(generated,/^port = 55321$/m);
    return /^project_id = "([^"]+)"$/m.exec(generated)?.[1];
  });
  assert.ok(ids.every(Boolean));
  assert.notEqual(ids[0],ids[1]);
});

test("setup refuses inherited hosted settings before running Supabase",platform,t => {
  const site = fixture(t);
  const result = site.run(["start"],{NEXT_PUBLIC_SUPABASE_URL:"https://demo-fixture.invalid"});
  assert.equal(result.status,1);
  assert.match(result.stderr,/NEXT_PUBLIC_SUPABASE_URL/);
  assert.deepEqual(site.calls(),[]);
});

test("a new demo at the same checkout path gets a fresh project identity",platform,t => {
  const site = fixture(t);
  const config = join(site.dir,"supabase/config.toml");
  const start = () => {
    const result = site.run(["start"]);
    assert.equal(result.status,0,result.stderr);
    return readFileSync(config,"utf8");
  };
  const original = start();
  assert.equal(start(),original);
  rmSync(site.dir,{recursive:true});
  rmSync(site.envFile);
  assert.notEqual(start(),original);
});

test("setup rejects a template without all expected local port declarations",platform,t => {
  const site = fixture(t);
  const config = readFileSync(site.config,"utf8").replace("port = 54321","port = 54221");
  writeFileSync(site.config,config);
  const result = site.run(["start"]);
  assert.equal(result.status,1);
  assert.match(result.stderr,/demo.+(?:configuration|ports)/i);
  assert.deepEqual(site.calls(),[]);
});

test("setup rejects changed credentials before restarting an owned demo",platform,t => {
  const site = fixture(t);
  const start = site.run(["start"]);
  assert.equal(start.status,0,start.stderr);
  const modified = readFileSync(site.envFile,"utf8").replace("fixture-service","modified-fixture-service");
  writeFileSync(site.envFile,modified);
  const previous = site.calls();
  const result = site.run(["start"],{DEMO_TEST_STOPPED:"1"});
  assert.equal(result.status,1);
  assert.match(result.stderr,/credentials disagree/i);
  assert.deepEqual(site.calls(),previous);
});

test("setup reuses a verified running demo without launching it again",platform,t => {
  const site = fixture(t);
  const result = site.run(["start"]);
  assert.equal(result.status,0,result.stderr);
  assert.ok(!site.calls().some(call => call.args.includes("start")));
});

test("setup checks the saved connection even without an environment file",platform,t => {
  const site = fixture(t);
  const start = site.run(["start"]);
  assert.equal(start.status,0,start.stderr);
  rmSync(site.envFile);
  const count = site.calls().length;
  const result = site.run(["start"],{DEMO_TEST_KEY:"different-fixture-service"});
  assert.equal(result.status,1);
  assert.match(result.stderr,/npm run demo:stop/);
  assert.ok(!site.calls().slice(count).some(call => call.args.includes("start")));
});

test("reset verifies the current demo credentials and requests a local reset",platform,t => {
  const site = fixture(t);
  const start = site.run(["start"]);
  assert.equal(start.status,0,start.stderr);
  const mismatch = site.run(["reset"],{DEMO_TEST_KEY:"different-fixture-service"});
  assert.equal(mismatch.status,1);
  assert.ok(!site.calls().some(call => call.args.includes("reset")));
  const reset = site.run(["reset"]);
  assert.equal(reset.status,0,reset.stderr);
  const command = site.calls().find(call => call.args.includes("reset"));
  assert.equal(command?.cwd,site.dir);
  assert.ok(command?.args.includes("--local"));
});

test("reset uses the current checkout migration set",platform,t => {
  const site = fixture(t);
  const start = site.run(["start"]);
  assert.equal(start.status,0,start.stderr);
  const source = join(site.root,"supabase/migrations");
  const current = "20261226000001_fixture.sql";
  rmSync(join(source,"20261226000000_fixture.sql"));
  writeFileSync(join(source,current),"-- updated synthetic migration\n");
  const reset = site.run(["reset"]);
  assert.equal(reset.status,0,reset.stderr);
  assert.deepEqual(site.calls().find(call => call.args.includes("reset"))?.migrations,[current]);
});

test("stop targets the checkout's stack after the template changes and without an environment",platform,t => {
  const site = fixture(t);
  const start = site.run(["start"]);
  assert.equal(start.status,0,start.stderr);
  rmSync(site.envFile);
  const config = readFileSync(join(site.dir,"supabase/config.toml"),"utf8");
  const id = /^project_id = "([^"]+)"$/m.exec(config)?.[1];
  writeFileSync(site.config,readFileSync(site.config,"utf8")+"\n# changed template\n");
  const stopped = site.run(["stop"]);
  assert.equal(stopped.status,0,stopped.stderr);
  const command = site.calls().at(-1);
  assert.equal(command?.cwd,site.dir);
  assert.ok(id);
  assert.deepEqual(command?.args.slice(-3),["stop","--project-id",id]);
});

test("maintenance rejects a workspace with an unrecognized configuration",platform,t => {
  const site = fixture(t);
  const start = site.run(["start"]);
  assert.equal(start.status,0,start.stderr);
  writeFileSync(join(site.dir,"supabase/config.json"),"{}");
  const previous = site.calls();
  const result = site.run(["stop"]);
  assert.equal(result.status,1);
  assert.match(result.stderr,/alternate configuration/);
  assert.deepEqual(site.calls(),previous);
});

test("setup refuses a remote Docker context without invoking Supabase",platform,t => {
  const site = fixture(t);
  const result = site.run(["start"],{DEMO_TEST_DOCKER_ENDPOINT:"ssh://demo-fixture.invalid"});
  assert.equal(result.status,1);
  assert.match(result.stderr,/local.+runtime/i);
  assert.deepEqual(site.calls(),[]);
});

test("setup pins Supabase to the verified Docker socket",platform,t => {
  const site = fixture(t);
  const result = site.run(["start"],{DOCKER_CONTEXT:"fixture-local"});
  assert.equal(result.status,0,result.stderr);
  assert.ok(site.calls().length);
  assert.ok(site.calls().every(call => call.host === "unix:///tmp/demo-test-docker.sock" && !call.context));
});

test("setup pins Supabase and the ownership probe to the same Podman socket",platform,t => {
  const site = fixture(t,"podman");
  const socket = "unix:///tmp/demo-test-podman.sock";
  const result = site.run(["start"],{DEMO_TEST_PORT_HOST:socket});
  assert.equal(result.status,0,result.stderr);
  assert.ok(site.calls().length);
  assert.ok(site.calls().every(call => call.host === socket && call.containerHost === socket));
});

test("setup refuses inconsistent or nonlocal runtime overrides",platform,t => {
  const cases = [
    {runtime:"docker",host:"unix:///tmp/demo-other.sock"},
    {runtime:"podman",host:"tcp://remote-fixture.invalid:2375"},
  ];
  for (const {runtime,host} of cases) {
    const site = fixture(t,runtime);
    const result = site.run(["start"],{DOCKER_HOST:host});
    assert.equal(result.status,1);
    assert.match(result.stderr,/local.+runtime/i);
    assert.deepEqual(site.calls(),[]);
  }
});

test("the demo launcher refuses inherited proxy routing",platform,t => {
  const site = fixture(t);
  const start = site.run(["start"]);
  assert.equal(start.status,0,start.stderr);
  const count = site.calls().length;
  const preload = pathToFileURL(resolve("scripts/demo-environment.mjs")).href;
  const result = site.runNode(["--import",preload,"-e",""],{HTTP_PROXY:"http://proxy-fixture.invalid:8118"});
  assert.equal(result.status,1);
  assert.match(result.stderr,/Unset HTTP_PROXY/);
  assert.equal(site.calls().length,count);
});

test("Playwright rejects an inherited hosted origin before starting its server",platform,t => {
  const site = fixture(t);
  const start = site.run(["start"]);
  assert.equal(start.status,0,start.stderr);
  const config = resolve("playwright.config.ts");
  const refused = site.runNode(["--import",tsxLoader,config],{APP_URL:"https://demo-fixture.invalid"});
  assert.equal(refused.status,1);
  assert.match(refused.stderr,/Unset APP_URL/);
  const content = `
    const config = (await import(${JSON.stringify(pathToFileURL(config).href)})).default;
    if (config.webServer.reuseExistingServer !== false || config.webServer.url ||
        !config.webServer.wait.stdout.test("✓ Ready in 1s") ||
        config.use.baseURL !== "http://127.0.0.1:3000") process.exitCode = 1;
  `;
  const safe = site.runNode(["--import",tsxLoader,"--input-type=module","-e",content]);
  assert.equal(safe.status,0,safe.stderr);
});

for (const script of ["scripts/seed.ts","tests/database.test.ts"]) {
  test(script + " rejects inherited Supabase settings before accessing fixtures",platform,t => {
    const site = fixture(t);
    const start = site.run(["start"]);
    assert.equal(start.status,0,start.stderr);
    const prior = site.calls();
    const result = site.runNode(["--import",tsxLoader,resolve(script)],{
      NEXT_PUBLIC_SUPABASE_URL:"https://demo-fixture.invalid",
    });
    assert.equal(result.status,1);
    assert.match(result.stderr,/Unset NEXT_PUBLIC_SUPABASE_URL/);
    assert.deepEqual(site.calls(),prior);
  });
}

test("the app preload accepts only the connection reported by its demo stack",platform,t => {
  const site = fixture(t);
  const start = site.run(["start"]);
  assert.equal(start.status,0,start.stderr);
  const preload = pathToFileURL(resolve("scripts/demo-environment.mjs")).href;
  const args = ["--import",preload,"-e",`
    if (process.env.NEXT_PUBLIC_SUPABASE_URL !== "http://127.0.0.1:55321") process.exitCode = 2;
  `];
  const refused = site.runNode(args,{DEMO_TEST_KEY:"different-fixture-service"});
  assert.equal(refused.status,1);
  assert.match(refused.stderr,/credentials disagree/);
  const safe = site.runNode(args);
  assert.equal(safe.status,0,safe.stderr);
});
