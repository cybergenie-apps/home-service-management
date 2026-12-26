import { openDemoStack, readDemoSettings, stackSettings, verifySettings } from "./demo-stack.mjs";

const settings = readDemoSettings();
const runtime = openDemoStack();
export const demoEnv = verifySettings(settings,stackSettings(runtime));
Object.assign(process.env,demoEnv);
