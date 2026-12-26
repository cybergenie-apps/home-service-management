import { demoEnv } from "./scripts/demo-environment.mjs";
import { demoPort } from "./scripts/demo-stack.mjs";
import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";

const mode = existsSync(".next/BUILD_ID") ? "start" : "dev";

export default defineConfig({
  testDir:"tests/browser",
  fullyParallel:false,
  workers:1,
  timeout:120000,
  expect:{timeout:10000},
  reporter:[["list"],["html",{open:"never"}]],
  use:{
    baseURL:demoEnv.APP_URL,headless:true,actionTimeout:12000,navigationTimeout:25000,trace:"retain-on-failure",screenshot:"only-on-failure",
    viewport:{width:1360,height:940},
    channel:process.env.PLAYWRIGHT_CHROME === "1" ? "chrome" : undefined,
    launchOptions:process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH}:undefined,
  },
  webServer:{
    command:"node --import ./scripts/demo-environment.mjs node_modules/next/dist/bin/next " + mode +
      " --hostname 127.0.0.1 --port " + demoPort,
    wait:{stdout:/\bReady in\b/},timeout:120000,reuseExistingServer:false,
    stdout:"pipe",stderr:"pipe",
  },
});
