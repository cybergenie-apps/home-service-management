import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";

if (existsSync(".env.local")) loadEnvFile(".env.local");
const url = process.env.APP_URL ?? "http://127.0.0.1:3000";

export default defineConfig({
  testDir:"tests/browser",
  fullyParallel:false,
  workers:1,
  timeout:120000,
  expect:{timeout:10000},
  reporter:[["list"],["html",{open:"never"}]],
  use:{
    baseURL:url,headless:true,actionTimeout:12000,navigationTimeout:25000,trace:"retain-on-failure",screenshot:"only-on-failure",
    viewport:{width:1360,height:940},
    channel:process.env.PLAYWRIGHT_CHROME === "1" ? "chrome" : undefined,
    launchOptions:process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH}:undefined,
  },
  webServer:{
    command:existsSync(".next/BUILD_ID") ? "npm run start -- --hostname 127.0.0.1" : "npm run dev -- --hostname 127.0.0.1",
    url:url+"/api/health",timeout:120000,reuseExistingServer:!process.env.CI,
    stdout:"pipe",stderr:"pipe",
  },
});
