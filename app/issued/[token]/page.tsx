import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PrintRecord } from "@/components/print-record";
import { readIssuedDocument } from "@/lib/document-snapshot";

export const dynamic="force-dynamic";
export const metadata:Metadata={title:"Issued document",robots:{index:false,follow:false},referrer:"no-referrer"};

export default async function IssuedDocument({params}:{params:Promise<{token:string}>}) {
  const doc=await readIssuedDocument((await params).token);
  if(!doc)notFound();
  return <PrintRecord id={doc.id} issuedRows={doc.rows}/>;
}
