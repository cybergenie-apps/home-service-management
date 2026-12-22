import type { MetadataRoute } from "next";
import { headers } from "next/headers";
import { publicSiteConfig } from "@/lib/public-site";

export const dynamic="force-dynamic";

export default async function robots():Promise<MetadataRoute.Robots> {
  const site=publicSiteConfig((await headers()).get("host"));
  return {rules:{userAgent:"*",allow:"/"},...(site.canonical?{sitemap:site.canonical+"sitemap.xml"}:{})};
}
