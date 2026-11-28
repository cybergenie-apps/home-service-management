"use client";

import { useState,type FormEvent } from "react";
import { definition } from "@/lib/definition";
import type { AppRecord } from "@/lib/model";
import { Failure,Glyph,messageOf,requestJson,Status } from "./ui";

export function WorkspaceSearch({onOpen}:{onOpen:(row:AppRecord)=>void}) {
  const [query,setQuery]=useState("");
  const [results,setResults]=useState<AppRecord[]>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  async function search(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();setBusy(true);setError("");
    try {setResults(await requestJson<AppRecord[]>("search",{query}));}
    catch(error) {setError(messageOf(error));}
    finally {setBusy(false);}
  }
  return <>
    <div className="view-heading"><div><h1>Search workspace</h1><p>Find related records from the same search.</p></div></div>
    <section className="panel feed-panel"><form className="actions v1-search-form" onSubmit={search}>
      <input type="search" aria-label="Search all records" value={query} minLength={2} maxLength={100}
        onChange={event=>setQuery(event.target.value)} required placeholder="Name, title or reference"/>
      <button className="button primary" type="submit" disabled={busy}><Glyph name="search" size={16}/> Search</button>
    </form></section>
    {error?<Failure>{error}</Failure>:null}
    {results ? <div className="panel-gap" aria-live="polite">
      {results.length ? definition.entities.filter(entity=>results.some(row=>row.kind===entity.key)).map(entity=>
        <section className="panel feed-panel" key={entity.key}><div className="panel-heading"><h2>{entity.plural}</h2></div>
          <div className="feed-list">{results.filter(row=>row.kind===entity.key).map(row=><button type="button" className="feed-item"
            key={row.id} onClick={()=>onOpen(row)}>
            <span><strong>{row.title}</strong><small>{String(row.data.document_number??"")}</small></span>
            <Status value={row.status}/>
          </button>)}</div></section>) : <p className="empty-inline">No results in your workspace.</p>}
    </div>:null}
  </>;
}
