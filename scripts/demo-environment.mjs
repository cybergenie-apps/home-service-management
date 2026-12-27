import { openDemoStack, readDemoSettings, stackSettings, verifySettings } from "./demo-stack.mjs";

const settings = readDemoSettings();
const stack = openDemoStack({projectId:settings.DEMO_PROJECT_ID});
export const demoEnv = verifySettings(settings,stackSettings(stack));
Object.assign(process.env,demoEnv);
