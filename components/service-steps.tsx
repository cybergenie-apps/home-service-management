"use client";

type Props = {
  steps: string[];
  checked: string[];
  onChange: (next: string[]) => void;
  readOnly?: boolean;
};

export function ServiceSteps({steps, checked, onChange, readOnly}: Props) {
  return <fieldset className="field choices service-steps">
    <legend>Required service steps</legend>
    <p className="muted">{checked.length} of {steps.length} complete</p>
    <div className="option-list">
      {steps.map((title, index) => {
        const id = String(index);
        return <label key={title} className="toggle-line">
          <input type="checkbox" checked={checked.includes(id)} disabled={readOnly}
            onChange={(event) => onChange(event.target.checked ? [...checked, id] : checked.filter((step) => step !== id))}/>
          <span>{title}</span>
        </label>;
      })}
    </div>
  </fieldset>;
}
