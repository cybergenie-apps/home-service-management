import { PublicHeader } from "@/components/branding";
import { PublicPortal } from "@/components/public-portal";

export const metadata = {robots:{index:false,follow:false}};

export default async function PortalPage({params}:{params:Promise<{token:string}>}) {
  return <><PublicHeader/><PublicPortal token={(await params).token}/></>;
}
