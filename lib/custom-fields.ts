import { stringValue,type AppRecord } from "./model";
import { AppError } from "./validation";

export const fieldTargets=["customer","job","site","equipment","project"] as const;
export function customFields(records:AppRecord[],kind:string,location:string|null) {
  return records.filter(row=>row.kind==="custom_field"&&row.status==="active"&&row.data.target===kind&&
    (!row.location_id||row.location_id===location)).sort((a,b)=>Number(a.data.display_order??0)-Number(b.data.display_order??0)||a.title.localeCompare(b.title));
}
export function readCustomValues(input:unknown):Record<string,string> {
  if(!input)return {};
  try {
    const value:unknown=typeof input==="string"?JSON.parse(input):input;
    if(value && typeof value==="object"&&!Array.isArray(value)) return Object.fromEntries(Object.entries(value)
      .filter(([key,answer])=>/^[0-9a-f-]{36}$/.test(key)&&typeof answer==="string"));
  }catch{}
  throw new AppError("Check the additional field values.");
}
export function updateCustomValues(fields:AppRecord[],previous:unknown,input:unknown,requireAll:boolean) {
  const existing=readCustomValues(previous);
  const next={...existing,...readCustomValues(input)};
  for(const field of fields) {
    const value=next[field.id]?.trim()??"";
    const valid=value.length<=500 && (!value || (
      (field.data.value_type!=="Number"||/^-?\d{1,12}(\.\d{1,5})?$/.test(value)) &&
      (field.data.value_type!=="Yes/No"||["Yes","No"].includes(value)) &&
      (field.data.value_type!=="Date"||/^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
        new Date(value).toISOString().slice(0,10)===value)
    ));
    if(!valid)throw new AppError("Check "+field.title+".");
    if(!value && requireAll && field.data.required===true)throw new AppError(field.title+" is required.");
    existing[field.id]=value;
  }
  return existing;
}
export type StatusTone="neutral"|"calm"|"warm"|"alert";
type Presentation={label:string;tone?:StatusTone;position:number};
const statusTones:Record<string,StatusTone>={Neutral:"neutral",Green:"calm",Amber:"warm",Red:"alert"};
export function customStatus(records:AppRecord[],kind:string) {
  return new Map<string,Presentation>(records.filter(row=>row.kind==="status_label"&&row.status==="active"&&row.data.target===kind)
    .map(row=>[stringValue(row.data.stage),{label:row.title,tone:statusTones[stringValue(row.data.badge_color)],
      position:typeof row.data.display_order==="number"&&row.data.display_order>0?row.data.display_order:Infinity}]));
}

export function orderedStatuses(states:readonly string[],presentation:Map<string,Presentation>) {
  return states.toSorted((a,b)=>(presentation.get(a)?.position??Infinity)-(presentation.get(b)?.position??Infinity));
}
