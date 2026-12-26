import { env } from "node:process";
import { createClient } from "@supabase/supabase-js";
import { AppError } from "./validation";

type Failure = { message: string; code?: string; details?: string };

export function must<T>(result: {data:T; error:Failure|null}): T {
  const { data, error } = result;
  if (!error) return data;
  const match = /^(CAPACITY|STALE|SCHEDULE|HOLD_EXPIRED|CREDIT|PAYMENT|RATE_LIMIT|ACCESS|CHECKLIST|DEPENDENCY|ATTACHMENT):\s*(.*)/.exec(error.message);
  if (match) throw new AppError(match[2],match[1] === "RATE_LIMIT" ? 429 : match[1] === "ACCESS" ? 403 : 409,match[1]);
  if (error.code === "23505") throw new AppError("This operation already exists. Refresh and try again.",409,"DUPLICATE");
  if (error.code === "23503") throw new AppError("A linked record is no longer available.",409,"REFERENCE");
  console.error("Database request failed", {code:error.code});
  throw new AppError("The data service could not complete the request.",503,"DATABASE");
}

export function first<T>(data: T | T[]): NonNullable<T> {
  const row = Array.isArray(data) ? data[0] : data;
  if (row == null) throw new AppError("This record could not be found.",404,"NOT_FOUND");
  return row as NonNullable<T>;
}

export function publicConfig() {
  // A dynamic lookup keeps Turbopack from freezing these server-side values at build time.
  const url = Reflect.get(env,"NEXT_PUBLIC_SUPABASE_URL") as string | undefined;
  const key = Reflect.get(env,"NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY") as string | undefined;
  if (!url || !key) throw new AppError("Set the Supabase URL and publishable key. See the deployment guide.",503,"CONFIG");
  return { url, key };
}

export function admin() {
  const {url} = publicConfig();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new AppError("Set the server-side Supabase key. See the deployment guide.",503,"CONFIG");
  return createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
}

export type AdminClient = ReturnType<typeof admin>;

export function appOrigin() {
  const configured = process.env.APP_URL;
  if (!configured) throw new AppError("Set APP_URL to the deployed app origin.",503,"CONFIG");
  const origin = new URL(configured);
  if (origin.protocol !== "https:" && !["127.0.0.1","localhost","::1","[::1]"].includes(origin.hostname)) {
    throw new AppError("The deployed app URL must use HTTPS.",503,"CONFIG");
  }
  return origin.origin;
}

export function integrationsMode(): "disabled" | "demo" | "live" {
  const mode = process.env.INTEGRATIONS_MODE;
  if (mode === "live") return "live";
  if (mode === "demo") {
    const local = ["127.0.0.1","localhost","[::1]"].includes(new URL(appOrigin()).hostname);
    const localDb = ["127.0.0.1","localhost","[::1]"].includes(new URL(publicConfig().url).hostname);
    if (!local || !localDb || process.env.VERCEL_ENV === "production") {
      throw new AppError("Demo integrations require both an app and Supabase on loopback.",503,"CONFIG");
    }
    return "demo";
  }
  return "disabled";
}
