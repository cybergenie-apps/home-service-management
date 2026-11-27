import { PublicHeader } from "@/components/branding";
import { PublicRequest } from "@/components/public-request";

export default async function RequestPage({searchParams}:{searchParams:Promise<{mode?:string;pass?:string}>}) {
  const params = await searchParams;
  return <><PublicHeader/><PublicRequest initialMode={params.mode} pass={params.pass}/></>;
}
