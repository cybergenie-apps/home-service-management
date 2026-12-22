import Image from "next/image";
import Link from "next/link";
import { publicSiteConfig } from "@/lib/public-site";
import { definition } from "@/lib/definition";

export function ProductMark({className}:{className?:string}) {
  const name=publicSiteConfig().name;
  return <Link href="/" className={"product-mark "+(className ?? "")}>
    <Image src="/cyber-genie.png" alt="" width={38} height={38} priority/>
    <span><strong>{name??definition.title}</strong><small>{name?"Service portal · Cyber Genie":"Cyber Genie"}</small></span>
  </Link>;
}

export function PublicHeader() {
  return <header className="public-header">
    <div className="public-frame header-inner">
      <ProductMark/>
      <nav aria-label="Public navigation"><Link className="button subtle" href="/sign-in">Staff sign in</Link></nav>
    </div>
  </header>;
}
