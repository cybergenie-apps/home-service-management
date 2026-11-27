# Home Service Ops features

Self-hostable scheduling, estimates, dispatch, and invoicing for independent service businesses. Start with the synthetic demo in the [deployment guide](DEPLOY.md).

## Daily work

- Publish services and intake forms. Maintain customer, service address, and team records. Keep a price book for standard materials, labor, and services.
- Draft itemized estimates, send approval links, and schedule accepted work. Assign technicians and protect booked visit slots. Capture service checklists, photos, time, and completed work.
- Issue invoices, export receipts and work orders, collect a Stripe payment, schedule reminders, and review open balances. Customer links cover estimates, jobs, and invoices.
- Set recurring service intervals, generate the next visit, and use reports and CSV exports for jobs and recorded payments.

## Shared features

- Private staff workspace, date and location controls, scoped access, responsive forms, and a printable view where an operational document is useful.
- Public request and customer pages use access scoped to the current record. Operator staff can share an expiring link. Use the Activity tab for updates and attachments, and Customer tools for payments or queued messages where applicable.
- CSV export for each record type, CSV preview and import, and repeatable imports using an optional `import_key`. Imports are limited to 100 rows per batch and save valid rows independently.
- Operational reporting summarizes the most recent 1,000 records visible to the current workspace. Full CSV export per record type supports up to 10,000 records. Payments are in USD with operator-entered fees and taxes.
- Google sign-in per installation with Supabase email fallback. A verified Resend sender and a Linq API line enable live notifications. Use [setup](DEPLOY.md) to see each provider's steps.

## How to verify

The browser test submits a request, accepts an estimate, schedules and completes the job, creates an invoice, and records the signed test payment. The database suite verifies row access and concurrent booking and reconciliation behavior. Automated tests use local Auth and database services with synthetic records, a simulated Stripe Checkout, and a local delivery queue.

## Workflow references

[Housecall Pro features](https://www.housecallpro.com/features/) · [Jobber features](https://www.getjobber.com/features/) · [Topline Pro plans](https://www.toplinepro.com/pricing) · [Launch27 features](https://www.launch27.com/pricing/)

The shared scope covers day-to-day first-party workflows. Vendor-operated marketplaces, live OTA and accounting sync, native mobile apps, payroll, and general-purpose website builders are separate products or integrations.
