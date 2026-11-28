"use client";

import { useRef,useState,type FormEvent } from "react";
import type { AppRecord,Charge } from "@/lib/model";
import { displayDate,Failure,messageOf,Money,requestJson } from "./ui";

export function OfflineReceipts({record,payments,zone,canCollect,onSaved}:{
  record:AppRecord;payments:Charge[];zone:string;canCollect:boolean;onSaved:(row:AppRecord)=>Promise<void>;
}) {
  const pendingKey = useRef<string>(undefined);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [notice,setNotice] = useState("");
  const [reversing,setReversing] = useState("");
  const receipts = payments.filter(payment => payment.tender && payment.tender !== "stripe");

  async function update(event: FormEvent<HTMLFormElement>, payment?:string) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    setBusy(true);setError("");setNotice("");
    try {
      pendingKey.current ??= crypto.randomUUID();
      const updated = payment
        ? await requestJson<AppRecord>("payments/offline/reverse",{id:record.id,payment,reason:values.reason})
        : await requestJson<AppRecord>("payments/offline",{id:record.id,request:pendingKey.current,...values});
      pendingKey.current = undefined;
      if (payment) setReversing("");
      else form.reset();
      await onSaved(updated);
      setNotice(payment ? "Offline receipt reversed." : "Offline receipt recorded.");
    } catch (error) { setError(messageOf(error)); }
    finally { setBusy(false); }
  }

  return <section className="pad-divider">
    <h3>Offline receipts</h3>
    <p>Record cash, checks or bank payments against this balance.</p>
    {error ? <Failure>{error}</Failure>:null}
    {notice ? <p className="notice" role="status">{notice}</p>:null}
    {canCollect ? <form className="form-grid panel-gap" onSubmit={update}>
      <label className="field"><span>Receipt amount</span><input name="amount" inputMode="decimal" required placeholder="0.00"/></label>
      <label className="field"><span>Tender</span><select name="tender"><option value="cash">Cash</option>
        <option value="check">Check</option><option value="bank">Bank transfer</option><option value="other">Other</option>
      </select></label>
      <label className="field"><span>Received on</span><input type="date" name="received" required
        defaultValue={new Intl.DateTimeFormat("sv-SE",{timeZone:zone,dateStyle:"short"}).format(new Date())}/></label>
      <label className="field"><span>Reference</span><input name="reference" maxLength={180}/></label>
      <div className="actions"><button type="submit" className="button primary" disabled={busy}>Record receipt</button></div>
    </form>:null}
    {receipts.length ? <ul className="payment-list">{receipts.map(payment => <li key={payment.id}>
      <div><strong>{Money(payment.amount)} · {payment.tender}</strong>
        <small>{displayDate(payment.paid_at,zone,false)}{payment.reference ? " · "+payment.reference:""}</small></div>
      {payment.status === "refunded" ? <span>Reversed</span> : <button type="button" className="button subtle small"
        onClick={() => setReversing(payment.id)}>Reverse</button>}
    </li>)}</ul>:null}
    {reversing ? <form className="form-grid panel-gap" onSubmit={event => update(event,reversing)}>
      <label className="field"><span>Reason for reversal</span><input name="reason" required minLength={2} maxLength={400}/></label>
      <div className="actions"><button className="button primary" disabled={busy}>Confirm reversal</button>
        <button type="button" className="button subtle" onClick={() => setReversing("")}>Cancel</button></div>
    </form>:null}
  </section>;
}
