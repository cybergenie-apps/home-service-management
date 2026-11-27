"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { definition } from "@/lib/definition";
import { Failure, Glyph, messageOf, requestJson } from "./ui";

export function SignIn({google,expired}:{google:boolean;expired:boolean}) {
  const router = useRouter();
  const [email,setEmail] = useState("");
  const [password,setPassword] = useState("");
  const [useLink,setUseLink] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState(expired ? "This sign-in link has expired. Request a new one." : "");
  const [note,setNote] = useState("");
  async function signIn(event:FormEvent) {
    event.preventDefault();
    setError(""); setNote(""); setBusy(true);
    try {
      await requestJson("auth",{command:useLink ? "email" : "password",email,password:useLink ? undefined : password});
      if (useLink) setNote("If your account is active, check your inbox for a sign-in link.");
      else router.push("/workspace");
    } catch (error) { setError(messageOf(error)); }
    finally { setBusy(false); }
  }
  async function useGoogle() {
    setBusy(true); setError("");
    try {
      const {url} = await requestJson<{url:string}>("auth",{command:"google"});
      window.location.assign(url);
    } catch (error) { setError(messageOf(error)); setBusy(false); }
  }
  return <main className="auth-shell">
    <div className="panel auth-card">
      <span className="feature-icon"><Glyph name="people" size={22}/></span>
      <h1>Sign in</h1>
      <p>Access your {definition.title} workspace.</p>
      {error ? <Failure>{error}</Failure> : null}
      {note ? <p className="notice" role="status">{note}</p> : null}
      <form onSubmit={signIn}>
        <label className="field"><span>Email</span><input type="email" autoComplete="email" value={email}
          onChange={(event) => setEmail(event.target.value)} required/></label>
        {!useLink ? <label className="field"><span>Password</span><input type="password" autoComplete="current-password"
          value={password} onChange={(event) => setPassword(event.target.value)} required/></label> : null}
        <button className="button primary block" disabled={busy}>{busy ? "Please wait…" : useLink ? "Email a sign-in link" : "Sign in"}</button>
      </form>
      {google ? <button className="button subtle block" type="button" disabled={busy} onClick={useGoogle}>Continue with Google</button> : null}
      <button className="text-button" type="button" onClick={() => {setUseLink(!useLink);setNote("");setError("");}}>
        {useLink ? "Use a password" : "Use a sign-in link instead"}
      </button>
    </div>
  </main>;
}
