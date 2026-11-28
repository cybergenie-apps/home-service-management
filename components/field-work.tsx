"use client";

import { useEffect,useRef,useState,type FormEvent } from "react";
import type { FieldDetails } from "@/lib/field-work";
import type { AppRecord,Profile } from "@/lib/model";
import { toInstant } from "@/lib/validation";
import { displayDate,Failure,messageOf,Money,requestJson } from "./ui";

export function FieldWork({job,people,profile,zone,reload}:{
  job:AppRecord;people:Profile[];profile:Profile;zone:string;reload:()=>Promise<unknown>;
}) {
  const [work,setWork]=useState<FieldDetails>();
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const key=useRef<string>(undefined);
  const url="jobs/work?id="+job.id;
  const running=work?.time.find(row=>row.person_id===profile.id && !row.ended_at);
  const operator=["owner","manager","staff"].includes(profile.role);
  useEffect(()=>{
    let active=true;
    requestJson<FieldDetails>(url).then(data=>{if(active)setWork(data);}).catch(error=>{if(active)setError(messageOf(error));});
    return ()=>{active=false;};
  },[url]);
  async function change(path:string,action:string,values:Record<string,unknown>={},request?:string) {
    setError("");setBusy(true);
    try {
      key.current??=crypto.randomUUID();
      await requestJson(path,{id:job.id,request:request??key.current,action,...values});
      key.current=undefined;
      setWork(await requestJson<FieldDetails>(url));
      if(path==="jobs/material")await reload();
      return true;
    } catch(error) {setError(messageOf(error));return false;}
    finally {setBusy(false);}
  }

  async function manual(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    try {
      await change("jobs/clock","manual",{person:form.get("person"),
        start:toInstant(String(form.get("start")),zone),end:toInstant(String(form.get("end")),zone),note:form.get("note")});
    } catch(error) {setError(messageOf(error));}
  }
  async function issue(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await change("jobs/material","issue",Object.fromEntries(new FormData(event.currentTarget)));
  }

  const active=operator?!["completed","cancelled","archived"].includes(job.status):["scheduled","in_progress"].includes(job.status);
  const peopleById=new Map(people.map(person=>[person.id,person.name]));
  async function createTask(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=event.currentTarget;
    if(await change("jobs/tasks","add",{title:new FormData(form).get("title")}))form.reset();
  }
  return <section className="panel-gap pad-divider">
    <h3>Labor and materials</h3>
    {error?<Failure>{error}</Failure>:null}
    <div className="actions"><button type="button" className="button primary" disabled={busy ||
      !running && !["scheduled","in_progress"].includes(job.status)}
      onClick={()=>change("jobs/clock",running?"stop":"start",{},running?.id)}>
      {running?"Stop my timer":"Start my timer"}</button></div>
    {work?.time.length?<ul className="payment-list">{work.time.map(row=><li key={row.id}><div>
      <strong>{peopleById.get(row.person_id) ?? (row.person_id===profile.id?"You":"Team member")}</strong>
      <small>{displayDate(row.started_at,zone)}{row.ended_at?" – "+displayDate(row.ended_at,zone):" · Running"}{row.note?" · "+row.note:""}</small>
    </div></li>)}</ul>:null}
    {operator?<><details className="panel-gap"><summary>Record a manual labor entry</summary>
      <form className="form-grid panel-gap" onSubmit={manual}>
        <label className="field"><span>Worker</span><select name="person" required defaultValue={profile.id}>{people.map(person=>
          <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
        <label className="field"><span>Start</span><input name="start" type="datetime-local" required/></label>
        <label className="field"><span>End</span><input name="end" type="datetime-local" required/></label>
        <label className="field"><span>Reason</span><input name="note" required minLength={2} maxLength={300}/></label>
        <div className="actions"><button className="button subtle" type="submit" disabled={busy}>Save labor entry</button></div>
      </form></details></>:null}
      {active&&work?.inventory.length ? <form className="form-grid panel-gap" onSubmit={issue}>
        <label className="field"><span>Stocked part</span><select name="part" required><option value="">Choose part</option>
          {work.inventory.map(row=><option key={row.id} value={row.id} disabled={row.stock===0}>
            {row.title} · {row.stock} on hand</option>)}</select></label>
        <label className="field"><span>Units used</span><input name="quantity" type="number" min={1} required defaultValue={1}/></label>
        <div className="actions"><button className="button subtle" type="submit" disabled={busy}>Record part use</button></div>
      </form>:null}
      {work?.parts.length?<ul className="payment-list">{work.parts.map(row=><li key={row.id}><div>
        <strong>{row.part_name} · {row.quantity}</strong><small>{typeof row.unit_cost==="number"?Money(row.unit_cost*row.quantity):"Recorded"}{row.reversed_at?" · Returned":""}</small></div>
        {!row.reversed_at&&(operator||active)?<button type="button" className="button subtle small" disabled={busy} onClick={()=>{
          const note=window.prompt("Reason for returning this part");
          if(note)void change("jobs/material","reverse",{note},row.id);
        }}>Return to stock</button>:null}
      </li>)}</ul>:null}
      <div className="panel-gap pad-divider"><h3>Job tasks</h3>
        {active?<form className="form-grid" onSubmit={createTask}>
          <label className="field"><span>New task</span><input name="title" required minLength={2} maxLength={180}/></label>
          <div className="actions"><button type="submit" className="button subtle" disabled={busy}>Add job task</button></div>
        </form>:null}
        {work?.tasks.length?<ul className="payment-list">{work.tasks.map(task=><li key={task.id}>
          <div><strong>{task.title}</strong><small>{task.required?"Required before completion":"Additional task"}{
            task.assigneeId?" · "+(peopleById.get(task.assigneeId)??(task.assigneeId===profile.id?"You":"Assigned")):""
          }</small></div>
          <select aria-label={"Status for "+task.title} value={task.status} disabled={busy||!active} onChange={event=>
            void change("jobs/tasks","progress",{task:task.id,version:task.version,status:event.target.value})}>
            <option value="open">Open</option><option value="in_progress">In progress</option><option value="done">Done</option>
          </select>
        </li>)}</ul>:null}
      </div>
  </section>;
}
