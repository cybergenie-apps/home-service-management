# Home Service Ops: Field Service Management Software

Home Service Ops is for independent HVAC, plumbing, electrical, cleaning and other field-service businesses. Run service intake, itemized estimates, dispatch, recurring visits, technician checklists and time, materials, invoices and payments with linked customer, site and equipment history. It can cover the request-to-payment workflow teams buy Housecall Pro or Jobber for.

[Features and screenshots](docs/FEATURES.md) · [Compare alternatives](docs/COMPARISON.md) · [Setup](docs/DEPLOY.md) · [Contribute](CONTRIBUTING.md) · [Elastic License 2.0](LICENSE)

## Set up with a coding agent

Point Codex, Claude Cowork, or another coding agent to [this GitHub repository](https://github.com/cybergenie-apps/home-service-management), or paste one of the prompts below. Each prompt includes the repo URL.

### Run it locally

> Use the GitHub repo at https://github.com/cybergenie-apps/home-service-management. Read `AGENTS.md` and follow **Run it locally** in `docs/DEPLOY.md`. Check that Node 24 and Docker are ready, start the seeded local demo, and run the local checks. Use fictional data and simulated integrations. Show me the local URL, how to sign in, and one workflow I can try.

The [local demo](docs/DEPLOY.md#run-it-locally) runs on your computer and needs no cloud accounts.

<a name="run-it-locally-or-deploy-it"></a>

<a name="deploy-it"></a>

### Deploy it to the cloud

> Use the GitHub repo at https://github.com/cybergenie-apps/home-service-management. Read `AGENTS.md` and follow **Deploy to the cloud** in `docs/DEPLOY.md`. Walk me through setting up Vercel for hosting, Supabase for the database and sign-in, and Resend for emailed invitations and sign-in links. Ask whether I need SMS, call forwarding, online payments, or Google sign-in before setting them up. Have me enter secrets directly in the provider settings. Verify sign-in and the main workflow with test data. Keep live integrations disabled until I approve testing them.

The documented cloud setup uses Vercel for hosting, Supabase for data and sign-in, and Resend for emailed invitations, sign-in links, and app notifications. The other services below are optional. You may need to create cloud accounts and enter credentials yourself. [Cloud setup guide](docs/DEPLOY.md#deploy-to-the-cloud)

| Service | When you need it and what the free tier covers |
| --- | --- |
| Supabase | Required for your database, sign-in and files. Free includes 500 MB of database space, 50,000 monthly active users, 5 GB of uncached egress, 1 GB of file storage and up to two active Free projects. Low-activity projects can pause after seven days. [Supabase plans](https://supabase.com/pricing) |
| Vercel | The documented host. Use Pro or Enterprise for the included five-minute cron schedule. An eligible personal, noncommercial evaluation can use Hobby with the [daily schedule](docs/DEPLOY.md#daily-scheduling-on-vercel-hobby). Hobby includes 1 million function invocations. [Hobby](https://vercel.com/docs/plans/hobby) · [Cron limits](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing) |
| Resend and a domain | Used for app email and the guide’s Supabase SMTP setup for sign-in links and invitations. Verify a domain you control. Free allows 100 emails/day and 3,000/month. Domain registration is separate. [Resend plans](https://resend.com/pricing?product=transactional) |
| Twilio | Optional for SMS and call forwarding. The 30-day trial lists 100 SMS and 75 call minutes for testing, with verified numbers and country restrictions. Production numbers, usage and applicable registration or carrier fees are billed. [Trial limits](https://www.twilio.com/docs/usage/trials) |
| Stripe | Optional for online invoice payments. Use a free [sandbox](https://docs.stripe.com/testing) with no real charges. U.S. Standard Payments charges 2.9% + 30¢ per successful domestic card transaction. [Stripe pricing](https://stripe.com/us/pricing) |
| Google OAuth | Optional for Google sign-in. Create an OAuth client in your Google Cloud project. Access follows its consent settings and the app’s user permissions. [Configuration](https://supabase.com/docs/guides/auth/social-login/auth-google) |

## Common questions

### Can I dispatch technicians and track jobs through invoicing?

Yes. Turn a service request into an estimate, schedule and assign the visit, capture checklist and job history, then issue an invoice. [See the workflow and screenshots](docs/FEATURES.md#workflow-screenshots).

### Can I try it without cloud accounts?

Yes. Run the seeded demo with Node 24, npm, and Docker. It uses fictional data and simulated integrations. [Local setup](docs/DEPLOY.md#run-it-locally)

### What do I need to self-host it?

The hosted setup uses Vercel and Supabase. The documented email setup uses Resend for invitations, sign-in links, and app email. You can run the app for your own business with no software license fee under [Elastic License 2.0](LICENSE). Hosting and provider fees may apply. [Cloud setup and account requirements](docs/DEPLOY.md#deploy-to-the-cloud)

## Managed software by Cyber Genie

Visit [Cyber Genie](https://getcybergenie.com/) for managed small business software and custom builds.
