import { PrintRecord } from "@/components/print-record";
export const metadata={title:"Document | Cyber Genie",robots:{index:false,follow:false}};
export default async function PrintPage({searchParams}:{searchParams:Promise<{id?:string;message?:string}>}) {
  const query=await searchParams;
  return <PrintRecord id={query.id??""} message={query.message}/>;
}
