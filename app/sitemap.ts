import type { MetadataRoute } from "next";
import { headers } from "next/headers";
import { publicSiteConfig } from "@/lib/public-site";

export const dynamic="force-dynamic";

export default async function sitemap():Promise<MetadataRoute.Sitemap> {
  const site=publicSiteConfig((await headers()).get("host"));
  return site.canonical?[{url:site.canonical}]:[];
}
