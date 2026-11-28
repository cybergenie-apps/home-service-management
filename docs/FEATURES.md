# Home Service Ops features

Self-hostable scheduling, estimates, dispatch, and invoicing for independent service businesses. Start with the synthetic demo in the [deployment guide](DEPLOY.md).

## Daily work

- Publish services and intake forms. Maintain customer, service address, and team records. Keep a price book for standard materials, labor, and services.
- Draft itemized estimates, send approval links, and schedule accepted work. Assign technicians and protect booked visit slots. Capture service checklists, photos, time, and completed work.
- Issue invoices, export receipts and work orders, collect a Stripe payment, schedule reminders, and review open balances. Customer links cover estimates, jobs, and invoices.
- Set recurring service intervals, generate the next visit, and use reports and CSV exports for jobs and recorded payments.

## Required checklists for service visits

In **Services**, enter the **Required job checklist** with one step per line. Save a new job linked to that service from a request, approved estimate, or recurring plan. The job copies the checklist in use at the time it is created.

Technicians can check steps off and save their progress on the job. A job with required steps moves to **Completed** only when every step is checked. The staff work order shows the checklist and the state of each step. Changes to the service template apply to future jobs, and existing jobs keep their own copy.

## Workflow screenshots

These screenshots show the app in the seeded demo with fictional records.

### Dispatch overview

The office can see new requests, estimates that need follow-up, scheduled work, and open invoices.

![Home service dashboard with requests, estimates, active visits, and open invoices](screenshots/desktop-workspace.png)

### Request service

The customer submits the service address and describes the work they need.

![Mobile service request form with address and work description fields](screenshots/mobile-request.png)

### Accept an estimate

Customers can review the estimate and record their acceptance from the link.

![Customer portal confirming acceptance of a home service estimate](screenshots/accepted-estimate.png)

### Schedule a technician

The office turns the accepted estimate into a scheduled visit and assigns a technician.

![Scheduled job in the staff workspace showing the assigned technician and visit details](screenshots/scheduled-job.png)

### Pay the invoice

After the technician completes the job, the customer can pay the invoice from their portal.

![Paid home service invoice in the customer portal after a simulated checkout](screenshots/paid-invoice.png)

### Complete the service checklist

The required steps are recorded on the job and included in its staff work order.

![Completed home service job with three checked service steps](screenshots/completed-service-checklist.png)

## Shared features

- Private staff workspace, date and location controls, scoped access, responsive forms, and a printable view where an operational document is useful.
- Public request and customer pages use access scoped to the current record. Operator staff can share an expiring link. Use the Activity tab for updates and attachments, and Customer tools for payments or queued messages where applicable.
- CSV export for each record type, CSV preview and import, and repeatable imports using an optional `import_key`. Imports are limited to 100 rows per batch and save valid rows independently.
- Operational reporting summarizes the most recent 1,000 records visible to the current workspace. Full CSV export per record type supports up to 10,000 records. Payments are in USD with operator-entered fees and taxes.
- Google sign-in per installation with Supabase email fallback. A verified Resend sender and a Linq API line enable live notifications. Use [setup](DEPLOY.md) to see each provider's steps.

## How to verify

Run `npm run check` for lint, types, unit tests and a production build. With a fresh local Supabase database and demo seed, run `npm run test:db` and `npm run test:e2e`. See [deployment and local setup](DEPLOY.md) for the required environment. The suites use fictional records and simulated providers.

The browser suite follows a service request through an accepted estimate, dispatch and invoice payment. It also verifies credit allocation and reversal, original document snapshots, a reusable site, time-entry retries and the assigned technician’s mobile view.

## Workflow references

[Housecall Pro features](https://www.housecallpro.com/features/) · [Jobber features](https://www.getjobber.com/features/) · [Topline Pro plans](https://www.toplinepro.com/pricing) · [Launch27 features](https://www.launch27.com/pricing/) · [Jobber checklists](https://help.getjobber.com/en/articles/checklists/)

The shared scope covers day-to-day first-party workflows. Vendor-operated marketplaces, live OTA and accounting sync, native mobile apps, payroll, and general-purpose website builders are separate products or integrations.

## Dispatch, service history and receipts

Open **Dispatch board** to review a day by technician. Open a job to inspect the details, or select **Reschedule** to change the technician and time. You can also drag a visit to another technician and confirm its time before saving.

The job editor shows recent visits and invoices for the customer, with collected amounts after refunds. Jobs and invoices get stable numbers when created. Owners can set prefixes in **Document settings**.

In an open invoice, go to **Customer tools → Offline receipts** to record a check, cash payment or bank transfer. A partial receipt lowers the amount available through Stripe. Choose **Reverse** on an offline receipt to record a correction with a reason.

## Job sites, equipment, projects and field access

Create **Customer sites** for reusable addresses and contacts. Select a site when scheduling a job and attach any equipment serviced. Updating the site keeps the address saved with older visits. Link several visits with **Projects** and set the customer arrival window independently of the work slot.

Add per-visit **Job tasks** and check off the required service steps before completion. Invite **Field technician** accounts and assign them to jobs. They can open and update those jobs with the field view. Search from **Search workspace** for customer names, addresses, phone digits or document numbers.

## Labor and materials

A job’s **Labor and materials** section has start and stop controls for the signed-in worker. Office staff can add a timed manual entry with a reason. Configure **Stocked parts** first, then use a part on an active job or return it with a reason. Stock is checked and updated in the same transaction as the usage entry.

## Dispatch, field work and billing

Open **Dispatch board** for a daily schedule grouped by technician. Move a visit to another technician and confirm the times in the editor. The reservation window protects the technician’s schedule. The separate arrival window appears in customer details and scheduled-visit email.

Technicians can use the assigned-job view to record time, issue materials from inventory and return unused units. Customer sites, installed equipment and projects appear as linked records. Use job checklists for the required service steps and supplementary tasks for the visit.

The office can enter a check, bank transfer or cash receipt on an invoice. Any extra funds recorded on a customer invoice become customer credit. Use **Customer tools → Customer credit** on another invoice to apply or reverse the allocation. Stripe and offline entries share the collectible balance.

Managers can set document numbering, terms, footer, logo and CC in **Document settings**. When an estimate or invoice email is queued, the app retains its subject, body and document snapshot. Find it in **Activity → Sent document history** with its delivery attempts.

Use **Custom fields** for additional typed information and **Workflow labels** to update display wording. Reports and automation use the original stage keys. Open **Today** for the current schedule and balances. Use the move controls to save your widget order in this browser. Use **Reports** to export a selected time period. Financial totals are available to the owner and managers.

## Updated workflow screenshots

### Dispatch board

![The office reviews scheduled visits grouped by technician.](screenshots/dispatch-board.png)

### Today dashboard

![The office can reorder widgets for upcoming jobs, staffing, invoices and receipts.](screenshots/today-board.png)

### Mobile technician

![Assigned field staff can open the job and record their work from a phone.](screenshots/technician-mobile.png)

### Customer credit

![The office sees the credit available to apply to an open invoice.](screenshots/customer-credit.png)

### Operations report

![The workspace shows dated metrics and the records included in the CSV export.](screenshots/operations-report.png)
