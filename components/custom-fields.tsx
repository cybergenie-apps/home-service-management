"use client";
import type { AppRecord } from "@/lib/model";

export function CustomFields({fields,values,change}:{fields:AppRecord[];values:Record<string,string>;change:(id:string,value:string)=>void}) {
  return <section className="pad-divider panel-gap"><h3>Additional details</h3>
    <div className="form-grid">{fields.map(field=>{
      const value=values[field.id]??"";
      const required=field.data.required===true;
      return <label className="field" key={field.id}><span>{field.title}{required?" (required)":""}</span>
        {field.data.value_type==="Yes/No"?<select value={value} required={required} onChange={event=>change(field.id,event.target.value)}>
          <option value="">Choose…</option><option>Yes</option><option>No</option>
        </select>:<input type={field.data.value_type==="Date"?"date":"text"} inputMode={field.data.value_type==="Number"?"decimal":undefined}
          value={value} maxLength={500} required={required} onChange={event=>change(field.id,event.target.value)}/>}
      </label>;
    })}</div>
  </section>;
}
