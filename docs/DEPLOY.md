# Set up and deploy

## Try it locally

1. Install Node 24, npm, and a Docker-compatible container runtime. Start the container runtime. Clone this GitHub repository and enter its root.
2. Run `npm ci`, then `node scripts/local.mjs`. It starts local Supabase, seeds synthetic records, and writes the ignored `.env.local` without displaying keys. If you run several project stacks on one machine, stop the previous stack with `npm exec supabase -- stop` before starting this one. Each standalone demo uses ports 3000 and 54320–54324.
3. Run `npm run dev -- --hostname 127.0.0.1`. Visit `http://127.0.0.1:3000`, open the workspace, and sign in as `owner@example.test` with `LocalDemo-2026!`. These are local-only synthetic credentials. The sample vendor account is `vendor@example.test` with the same demo password.
4. Run `npm run check`, `npm run test:db`, and `PLAYWRIGHT_CHROME=1 npm run test:e2e` with desktop Chrome installed. For Playwright Chromium instead, install it with `npx playwright install chromium` and use `npm run test:e2e`. The tests exercise real local Supabase and simulated providers.
5. To reset a disposable local demo, run `npm run db:reset` and then `npm run demo:seed`. This resets the selected local application's database. Back up any demo edits you want first.

The demo uses a local mail viewer, local database, synthetic accounts, and simulated provider events. You'll see when a queued message is simulated and when a test checkout completes.

## Accounts for a hosted installation

| Account | What to prepare |
|---|---|
| GitHub | Access to this repository or your own fork, with permission to import it into Vercel. |
| Vercel | An account and project for this installation. Use a plan permitting commercial use, such as Pro for a business deployment. The scheduled endpoint runs every five minutes. |
| Supabase | A separate project per installation with Postgres, Auth, and Storage. Use a PostgreSQL 17 project or a supported later major version. Set the Auth site URL and callback before inviting users. |
| Resend and a domain you control | Verify the sending domain in Resend using your DNS provider. Create an API key for transactional messages, and configure Resend SMTP in Supabase Auth for sign-in links and invitations. |
| Twilio | An account and an SMS and voice-capable business number for live texts, replies, and optional call forwarding. Configure sender registration and webhooks for this installation. |
| Google Cloud | A Google OAuth client for this installation if you enable Google sign-in. Configure Google's authorized redirect URI exactly as shown in Supabase. |
| Stripe, where applicable | One Stripe account per installation. Start with test keys and a test webhook. An operator connects the account and explicitly enables live payments after verification. |

An agent may be able to guide setup while you create accounts, verify a domain, approve OAuth, or enter credentials yourself. Enter secrets directly in the appropriate dashboard or ignored environment file.

## Deploy

For v1, start with a new Supabase project. The CLI applies the initial schema from the single SQL file in the migrations directory. Use a separate project for any preview with persistent data.

1. Create the new Supabase project and record its exact project reference. For a hosted install, disable user self-signup in the Supabase Auth settings. Link the CLI with `npm exec supabase -- link --project-ref YOUR_PROJECT_REF`, review the target and its schema history using `npm exec supabase -- migration list --remote`, then apply `npm exec supabase -- db push --remote` to the reviewed project. The migration provisions private file storage and access policies. Back up an existing database before upgrading and verify the target before applying migrations.
2. Import the repository in Vercel as a Next.js project with Node 24 and `npm run build`. Use a separate Supabase project for previews that need persistent or writable data. In Vercel, set the URL and publishable key plus the server-side variables from `.env.example` for the intended environment. Set `APP_URL` to the site's HTTPS origin and `APP_TIMEZONE` to your business's default IANA time zone. Each location can specify its own. Generate independent random 32-byte values for `APP_LINK_SECRET` and `CRON_SECRET`. Keep the Supabase service-role key and provider credentials server-only. Vercel sends `CRON_SECRET` as a bearer token to `/api/cron`.
3. In Supabase Auth, set both the site URL and `https://YOUR_APP_HOST/auth/callback` in redirect allowlists. Configure custom SMTP. In the invite email template use a link such as `{{ .RedirectTo }}?token_hash={{ .TokenHash }}&type=invite`. In the magic-link template use `{{ .RedirectTo }}?token_hash={{ .TokenHash }}&type=magiclink`. For Google, enable the provider in Supabase, follow the provider's console prompts, set `GOOGLE_SIGN_IN_ENABLED=true`, and test an invited user. Staff and customer access are provisioned through application profiles.
4. For the first owner, make sure the CLI or ignored `.env.local` points to the reviewed hosted project and run `npm run owner:invite -- owner@your-company.example` with the actual owner address. Test the invitation and sign-in. Owners can invite staff, vendors, and linked customer accounts from Team access.
5. Keep integrations disabled while verifying the setup. To use your own providers set `INTEGRATIONS_MODE=live` and supply keys for the features you want. For Stripe sandbox use a test secret, webhook signing secret, and a subscription-capable account for the studio. Enable the Stripe Customer Portal if studio members should manage recurring billing. Register `https://YOUR_APP_HOST/api/webhooks/stripe` for Checkout completed, asynchronous success, expired sessions, charge refunds, invoice paid/failed, and deleted subscriptions. Follow the Twilio setup below to enable texting or call forwarding.
6. Confirm a staff login, an unrelated user's denied access, the main public-to-workspace workflow, and storage access before go-live. Use a test recipient you control, a Stripe test card, and a test phone number with consent to verify your own provider accounts. A successful local test does not establish live provider delivery. Confirm Vercel logs for cron and use the record's Customer tools tab to see accepted or failed notifications.
7. Follow the [recovery guide](RECOVERY.md) to back up the database and private attachments and rehearse a restore before upgrading. Rotate server secrets in the provider dashboards and the deployed environment. Keep preview and production keys separate.

### Configure Twilio

1. In the Twilio account for this installation, get a phone number with SMS and voice capabilities. Register the sender for the applicable messaging program before sending business texts. Set the E.164 number in `TWILIO_PHONE_NUMBER` and the owning account SID in `TWILIO_ACCOUNT_SID`.
2. Set `TWILIO_AUTH_TOKEN` as a server-side secret so the app can verify Twilio's signed webhooks. For outbound SMS, also set `TWILIO_API_KEY` and `TWILIO_API_SECRET` from a server-side Twilio API key authorized to create messages in that account.
3. Set `APP_URL` to the exact public HTTPS origin that Twilio can reach. Configure the number's incoming messaging webhook to send HTTP POST to `https://YOUR_APP_HOST/api/webhooks/twilio/sms`. If the number belongs to a Messaging Service, configure that service to defer to the number or send incoming messages to the same URL. The app registers a signed delivery callback URL with each outbound SMS.
4. For incoming calls on the same number, set `TWILIO_VOICE_FORWARD_TO` to the separate business phone that should ring. Configure the number's incoming voice webhook to send HTTP POST to `https://YOUR_APP_HOST/api/webhooks/twilio/voice`. The destination is set in the environment. Leave it blank to disable forwarding.
5. Enable `INTEGRATIONS_MODE=live` when you are ready to use the configured account. Use numbers you control for the first send, reply, STOP, and forwarding tests. The local demo generates synthetic Twilio settings and tests these flows without sending texts or placing calls.

The app checks consent at queueing and again at delivery. Keep SMS within 1,600 characters including the link and opt-out text. Twilio acceptance is shown as **Sent**. Signed callbacks update that entry to **Delivered** or **Failed** when available. If acceptance cannot be confirmed, check the Twilio Messaging logs before sending again. Replies appear on the most recent record that sent a text to that number. STOP suppresses later texts even when there is no matching record.

### Initial setup links

[Vercel plans](https://vercel.com/legal/terms) · [Supabase local development](https://supabase.com/docs/guides/local-development) · [Supabase Auth SMTP](https://supabase.com/docs/guides/auth/auth-smtp) · [Google sign-in](https://supabase.com/docs/guides/auth/social-sign-in/auth-google) · [Resend verified domains](https://resend.com/docs/dashboard/domains/introduction) · [Twilio SMS](https://www.twilio.com/docs/messaging) · [Twilio Voice](https://www.twilio.com/docs/voice) · [Twilio messaging registration](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc) · [Stripe testing](https://docs.stripe.com/testing)
