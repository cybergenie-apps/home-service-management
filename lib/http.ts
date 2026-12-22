import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import type { Profile } from "./model";
import { admin, appOrigin, must, publicConfig } from "./database";
import { AppError } from "./validation";

export async function authClient() {
  const {url,key} = publicConfig();
  const jar = await cookies();
  return createServerClient(url,key,{cookies:{
    getAll:() => jar.getAll(),
    setAll:(entries) => entries.forEach(({name,value,options}) => jar.set(name,value,options)),
  }});
}

export async function actor() {
  const auth = await authClient();
  const result = await auth.auth.getUser();
  if (result.error || !result.data.user) throw new AppError("Sign in to continue.",401,"SIGN_IN");
  const db = admin();
  const row = must(await db.from("app_profiles").select("*").eq("id",result.data.user.id).maybeSingle()) as Profile | null;
  if (!row?.active) throw new AppError("Ask your administrator to activate this account.",403,"ACCESS");
  return row;
}

export async function optionalActor() {
  try {
    return await actor();
  } catch (error) {
    if (error instanceof AppError && (error.status === 401 || error.status === 403)) return null;
    throw error;
  }
}

export function appResponse<T>(data: T, status = 200) {
  return Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
}

export async function jsonBody(request: Request) {
  const limit=64000;
  if(Number(request.headers.get("content-length"))>limit) throw new AppError("This request is too large.",413);
  const reader=request.body?.getReader();
  const decoder=new TextDecoder();
  let text="",bytes=0;
  if(reader) {
    for(;;) {
      const {value,done}=await reader.read();
      if(done)break;
      bytes+=value.byteLength;
      if(bytes>limit){await reader.cancel();throw new AppError("This request is too large.",413);}
      text+=decoder.decode(value,{stream:true});
    }
    text+=decoder.decode();
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AppError("This request could not be read.");
  }
}

export function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && origin !== appOrigin()) throw new AppError("Use the application to make this request.",403);
}

type Handler = (request: Request) => Promise<Response>;
export function route(handler: Handler): Handler {
  return async (request) => {
    try {
      return await handler(request);
    } catch (error) {
      if (error instanceof AppError) return appResponse({error:error.message,code:error.code},error.status);
      console.error("Unexpected application request error", {name:error instanceof Error ? error.name : "unknown"});
      return appResponse({error:"Something went wrong. Try again shortly.",code:"SERVER"},500);
    }
  };
}
