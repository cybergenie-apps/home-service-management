import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { PublicHeader } from "@/components/branding";
import { Glyph } from "@/components/ui";
import { definition } from "@/lib/definition";
import { publicCatalog } from "@/lib/intake";
import { publicSiteConfig } from "@/lib/public-site";
import type { PublicOffer } from "@/lib/model";

export const dynamic="force-dynamic";
const currency=new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"});
const description="Choose a service or request a quote. Share the service address and preferred visit timing for the team to review.";

export async function generateMetadata():Promise<Metadata> {
  const site=publicSiteConfig((await headers()).get("host"));
  const title=(site.name??definition.title)+" | Service requests and quotes";
  return {
    title,description,robots:{index:site.indexable,follow:site.indexable},
    ...(site.canonical?{
      alternates:{canonical:site.canonical},
      openGraph:{type:"website",title,description,url:site.canonical,siteName:site.name!},
      twitter:{card:"summary",title,description},
    }:{}),
  };
}

export default async function Home() {
  const requestHeaders=await headers();
  const site=publicSiteConfig(requestHeaders.get("host"));
  let services:PublicOffer[]|null=null;
  try { services=(await publicCatalog()).catalog.service??[]; } catch {}
  const identity=site.canonical&&site.name?JSON.stringify({"@context":"https://schema.org","@type":"WebSite",
    name:site.name,url:site.canonical}).replace(/</g,"\\u003c"):null;
  return <>
    <PublicHeader/>
    {identity?<script type="application/ld+json" nonce={requestHeaders.get("x-nonce")??undefined} dangerouslySetInnerHTML={{__html:identity}}/>:null}
    <main className="public-frame landing">
      <div className="landing-copy">
        <h1>{definition.headline}</h1>
        <p className="lede">Choose a published service and suggest a visit window, or tell us what you need for a quote. The team will review your request and confirm the details before scheduling.</p>
        <div className="actions">
          <Link className="button primary" href="/request?mode=service">Book a service<Glyph name="right"/></Link>
          <Link className="button subtle" href="/request?mode=request">Request a quote</Link>
        </div>
        {site.contactUrl?<p className="landing-contact"><a href={site.contactUrl}>Contact the business</a></p>:null}
        {site.privacyUrl?<p className="landing-contact"><a href={site.privacyUrl}>Privacy notice</a></p>:null}
      </div>
      <section className="landing-services" aria-labelledby="service-heading">
        <h2 id="service-heading">Available services</h2>
        {services===null?<p className="muted">The service list is temporarily unavailable.</p>:
          services.length?<ul className="landing-service-list">{services.slice(0,5).map(service=><li key={service.id}>
            <h3>{service.title}</h3>
            {service.description?<p>{service.description}</p>:null}
            {service.amount_cents>0?<small>Starting at {currency.format(service.amount_cents/100)}</small>:null}
          </li>)}</ul>:<p className="muted">No services are listed right now. Describe your work in a quote request.</p>}
        {services&&services.length>0?<Link className="back-link" href="/request?mode=service">See service options <Glyph name="right" size={17}/></Link>:null}
      </section>
    </main>
  </>;
}
