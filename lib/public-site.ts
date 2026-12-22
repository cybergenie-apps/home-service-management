import { isIP } from "node:net";

function httpsLink(value:string|undefined) {
  const url=value?URL.parse(value):null;
  return url?.protocol==="https:"&&!url.username&&!url.password?url:null;
}

export function publicSiteConfig(host?:string|null,env:Record<string,string|undefined>=process.env) {
  const candidate=env.PUBLIC_BUSINESS_NAME?.trim();
  const name=candidate&&candidate.length<=120&&!/[\u0000-\u001f\u007f]/.test(candidate)?candidate:null;
  const origin=httpsLink(env.APP_URL);
  const hostname=origin?.hostname.toLowerCase()??"";
  const publicOrigin=origin&&origin.pathname==="/"&&!origin.search&&!origin.hash&&hostname.includes(".")&&
    !isIP(hostname)&&![".localhost",".local",".internal",".test",".invalid",".example"].some(suffix=>hostname.endsWith(suffix))
    ?origin:null;
  const indexable=env.PUBLIC_SITE_INDEXABLE==="true"&&env.NODE_ENV==="production"&&!!name&&!!publicOrigin&&
    env.INTEGRATIONS_MODE!=="demo"&&(!env.VERCEL_ENV||env.VERCEL_ENV==="production")&&
    host?.toLowerCase()===publicOrigin.host.toLowerCase();
  return {
    name,indexable:!!indexable,canonical:indexable?publicOrigin!.origin+"/":null,
    privacyUrl:httpsLink(env.PUBLIC_PRIVACY_URL)?.href??null,
    contactUrl:httpsLink(env.PUBLIC_CONTACT_URL)?.href??null,
  };
}
