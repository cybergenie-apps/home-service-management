# Home Service Ops

Home Service Ops is for independent HVAC, plumbing, electrical, cleaning and other field-service businesses. Run service intake, itemized estimates, dispatch, recurring visits, technician checklists and time, materials, invoices and payments with linked customer, site and equipment history. It can cover the request-to-payment workflow teams buy Housecall Pro or Jobber for.

[Features and screenshots](docs/FEATURES.md) · [Compare alternatives](docs/COMPARISON.md) · [Setup](docs/DEPLOY.md) · [Contribute](CONTRIBUTING.md) · [Elastic License 2.0](LICENSE)

## Set up with a coding agent

Open this repo in Codex, Claude Cowork, or another coding agent and copy the prompt for what you want to do.

### Run it locally

> Read `AGENTS.md` and `docs/DEPLOY.md`. Check that Node 24 and Docker are ready, start the seeded local demo, and run the local checks. Use fictional data and simulated integrations. Show me the local URL, how to sign in, and one workflow I can try.

The [local demo](docs/DEPLOY.md#try-it-locally) runs on your computer and needs no cloud accounts.

<a name="run-it-locally-or-deploy-it"></a>

### Deploy it

> Read `AGENTS.md` and `docs/DEPLOY.md`. Help me deploy this app using my own accounts. Use the table below to explain which services and plans I need. Guide me through database setup, hosting, and the integrations I choose. Have me enter secrets directly in the provider settings. Verify sign-in and the main workflow with test data. Keep live integrations disabled until I approve testing them.

You may need to create the accounts and enter credentials yourself. Follow the [hosted setup guide](docs/DEPLOY.md#accounts-for-a-hosted-installation) for the full steps.

| Service | When you need it and what the free tier covers |
| --- | --- |
| Supabase | Required for your database, sign-in and files. Free includes 500 MB of database space, 50,000 monthly active users, 5 GB of uncached egress, 1 GB of file storage and up to two active Free projects. Low-activity projects can pause after seven days. [Supabase plans](https://supabase.com/pricing) |
| Vercel | The documented host. Use Pro or Enterprise for the included five-minute cron schedule. An eligible personal, noncommercial evaluation can use Hobby with the [daily schedule](docs/DEPLOY.md#daily-scheduling-on-vercel-hobby). Hobby includes 1 million function invocations. [Hobby](https://vercel.com/docs/plans/hobby) · [Cron limits](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing) |
| Resend and a domain | Configure DNS for a sender you control to enable live app email and SMTP for sign-in links and invitations. Free allows 100 emails/day and 3,000/month. Domain registration is separate. [Resend plans](https://resend.com/pricing?product=transactional) |
| Twilio | Optional for SMS and call forwarding. The 30-day trial lists 100 SMS and 75 call minutes for testing, with verified numbers and country restrictions. Production numbers, usage and applicable registration or carrier fees are billed. [Trial limits](https://www.twilio.com/docs/usage/trials) |
| Stripe | Optional for online invoice payments. Use a free [sandbox](https://docs.stripe.com/testing) with no real charges. U.S. Standard Payments charges 2.9% + 30¢ per successful domestic card transaction. [Stripe pricing](https://stripe.com/us/pricing) |
| Google OAuth | Optional for Google sign-in. Create an OAuth client in your Google Cloud project. Access follows its consent settings and the app’s user permissions. [Configuration](https://supabase.com/docs/guides/auth/social-login/auth-google) |
