import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { z } from "zod";
import { admin, appOrigin, must } from "../lib/database";
import { parse } from "../lib/validation";

if (existsSync(".env.local")) loadEnvFile(".env.local");
const email = parse(z.email("Use npm run owner:invite -- your-owner-email"),process.argv[2]);
const db = admin();
const existing = must(await db.from("app_profiles").select("id").eq("role","owner").limit(1));
if (existing?.length) throw new Error("This installation already has an owner. Use Team access for new invitations.");
const invite = await db.auth.admin.inviteUserByEmail(email,{redirectTo:appOrigin()+"/auth/callback"});
if (invite.error || !invite.data.user) throw new Error("Supabase could not invite the owner. Verify the email and SMTP setup.");
must(await db.from("app_profiles").insert({id:invite.data.user.id,name:email.split("@")[0].slice(0,120),role:"owner"}));
console.log("Owner invitation created. Open the sign-in link sent by your configured Supabase mail service.");
