import { PublicHeader } from "@/components/branding";
import { PublicRequest } from "@/components/public-request";
import { publicSiteConfig } from "@/lib/public-site";
import { defaultZone } from "@/lib/records";

export const metadata={title:"Request service or a quote",robots:{index:false,follow:false}};

export default async function RequestPage({searchParams}:{searchParams:Promise<{mode?:string;pass?:string}>}) {
  const params = await searchParams;
  const site=publicSiteConfig();
  return <><PublicHeader/><PublicRequest initialMode={params.mode} pass={params.pass} defaultZone={defaultZone} privacyUrl={site.privacyUrl}/></>;
}
