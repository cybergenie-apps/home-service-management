import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

export function proxy(request:NextRequest) {
  const nonce=randomBytes(16).toString("base64");
  const development=process.env.NODE_ENV==="development";
  const database=URL.parse(process.env.NEXT_PUBLIC_SUPABASE_URL??"");
  const databaseOrigin=database&&["http:","https:"].includes(database.protocol)?database.origin:"";
  const policy=[
    "default-src 'self'",
    "script-src 'self' 'nonce-"+nonce+"' 'strict-dynamic'"+(development?" 'unsafe-eval'":""),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:"+ (databaseOrigin?" "+databaseOrigin:""),
    "font-src 'self' data:",
    "connect-src 'self'"+(databaseOrigin?" "+databaseOrigin:"")+(development?" ws: wss:":""),
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
  const requestHeaders=new Headers(request.headers);
  requestHeaders.set("x-nonce",nonce);
  requestHeaders.set("Content-Security-Policy",policy);
  const response=NextResponse.next({request:{headers:requestHeaders}});
  response.headers.set("Content-Security-Policy",policy);
  return response;
}

export const config={
  matcher:[{source:"/((?!api/|auth/|_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|cyber-genie.png).*)",
    missing:[{type:"header",key:"next-router-prefetch"},{type:"header",key:"purpose",value:"prefetch"}]}],
};
