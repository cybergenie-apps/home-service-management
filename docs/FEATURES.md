# Home Service Ops features

Self-hostable scheduling, estimates, dispatch, and invoicing for independent service businesses. Start with the synthetic demo in the [deployment guide](DEPLOY.md).

## Contents

- [Feature overview](#feature-overview)
- [Daily work](#daily-work)
- [Required checklists for service visits](#required-checklists-for-service-visits)
- [Workflow screenshots](#workflow-screenshots)
- [Shared features](#shared-features)
- [How to verify](#how-to-verify)
- [Workflow references](#workflow-references)
- [Dispatch, service history and receipts](#dispatch-service-history-and-receipts)
- [Job sites, equipment, projects and field access](#job-sites-equipment-projects-and-field-access)
- [Labor and materials](#labor-and-materials)
- [Dispatch, field work and billing](#dispatch-field-work-and-billing)
- [Updated workflow screenshots](#updated-workflow-screenshots)
- [Supported features](#supported-features)

## Feature overview

- **Quote the work**. Capture service requests, maintain a price book, and send estimates customers can approve from a link.
- **Dispatch and complete visits**. Assign technicians, coordinate recurring jobs, and record tasks, photos, hours and parts in the field.
- **Collect payment**. Issue invoices, apply offline receipts or credits, accept card payments and review balances.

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

The customer submits the service address and describes the work they need. A service booking requests a visit window when supplied, and the dispatch team confirms the appointment. Public requests establish a contact for that request. The office can review duplicate contact details before linking later work.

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
- Public request and customer pages use access scoped to the current record. Operator staff can share an expiring link for a customer. A link remains valid for routine edits until expiration, while a change to customer ownership, location or contact authorization requires a new link. Guest estimate approval records the reviewed version and the customer’s agreement to the displayed terms. When the office records the accepted status, the app retains the operator, time and saved version for that action. Use the Activity tab for updates and attachments, and Customer tools for payments or queued messages where applicable.
- CSV export for each record type, CSV preview and import, and repeatable imports using an optional `import_key`. Imports are limited to 100 rows per batch and save valid rows independently.
- Operational reporting summarizes the most recent 1,000 records visible to the current workspace. Full CSV export per record type supports up to 10,000 records. Payments are in USD with operator-entered fees and taxes.
- Google sign-in per installation with Supabase email fallback. A verified Resend sender enables live email. Twilio supports consent-based SMS, delivery updates, replies on existing records, and STOP and START handling with Advanced Opt-Out. The same business number can forward incoming calls to a configured phone. Use [setup](DEPLOY.md) to see each provider's steps.

## How to verify

Run `npm run check` for lint, types, unit tests and a production build. With a fresh local Supabase database and demo seed, run `npm run test:db` and `npm run test:e2e`. See [deployment and local setup](DEPLOY.md) for the required environment. The suites use fictional records and simulated providers.

The browser suite follows a service request through estimate acceptance, dispatch and invoice payment. It also verifies an unchanged recipient document after the live invoice is edited, older financial history beyond the workspace list, role-scoped field history, simultaneous stock requests, field task updates, hours corrections and CSV totals, and status labels that preserve the original keys.

## Workflow references

See the [comparison with other tools](COMPARISON.md) for examples of where the workflows overlap.

## Dispatch, service history and receipts

Open **Dispatch board** to review a day by technician. Open a job to inspect the details, or select **Reschedule** to change the technician and time. You can also drag a visit to another technician and confirm its time before saving.

Open a job to see the customer's completed visit count, total invoiced, payments received, refunds and net collected. The timeline links to visits, invoices and receipts from the customer's full recorded history. Select **Load earlier records** to see more. Staff scoped to one location see records from that location. An assigned technician sees prior completed work at the same customer site and its service summaries. Jobs and invoices get stable numbers when created. Owners can set prefixes in **Document settings**.

In an open invoice, go to **Customer tools → Offline receipts** to record a check, cash payment or bank transfer. A partial receipt lowers the amount available through Stripe. Choose **Reverse** on an offline receipt to record a correction with a reason.

## Job sites, equipment, projects and field access

Create **Customer sites** for reusable addresses and contacts. Select a site when scheduling a job and attach any equipment serviced. Updating the site keeps the address saved with older visits. Link several visits with **Projects** and set the customer arrival window independently of the work slot.

Add per-visit **Job tasks** and check off required service steps before completion. Invite **Field technician** accounts and assign them to jobs. In an active assigned job, technicians can add supplementary tasks, update progress and finish required tasks. Search from **Search workspace** for customer names, addresses, phone digits or document numbers.

## Labor and materials

A job’s **Labor and materials** section has start and stop controls for the signed-in worker. Configure **Stocked parts** first. Assigned technicians can issue a part against the job and return unused units with a reason. The field view shows quantities and availability. Office users can see recorded unit costs. A single transaction updates stock and the usage entry.

Open **Work hours** to review completed timers and manual entries by date, worker and location. Use **Add standalone hours** for work outside a visit, or **Correct hours** and enter a reason to revise an existing entry. The database retains the original and revised times. The export includes seconds and decimal hours inside the selected pay period, with a total and correction counts.

## Dispatch, field work and billing

Open **Dispatch board** for a daily schedule grouped by technician. Move a visit to another technician and confirm the times in the editor. A scheduled or in-progress visit reserves at least one active technician slot. Choose a linked account for the assigned field worker. Unlinked slots remain visible on dispatch, and moving an assigned visit to an unlinked slot clears the old account when it is no longer part of the visit. Stop a running timer before moving or closing the job. The separate arrival window appears in customer details and scheduled-visit email.

Technicians can use the assigned-job view to record time, issue materials from inventory and return unused units. Customer sites, installed equipment and projects appear as linked records. Use job checklists for the required service steps and supplementary tasks for the visit.

The office can enter a check, bank transfer or cash receipt on an invoice. Any extra funds recorded on a customer invoice become customer credit. Use **Customer tools → Customer credit** on another invoice to apply or reverse the allocation. Stripe and offline entries share the collectible balance. A positive invoice closes as paid when posted receipts and credit cover the total. Managers can review an outstanding checkout or resume a refund from Customer tools. A checkout with uncertain provider status stays open for reconciliation.

Managers can set document numbering, terms, footer, logo and CC in **Document settings**. With **Include customer link** selected, a queued estimate or invoice email includes a live customer portal and a separate **View the issued document** link that renders the saved document. Both links expire 30 days after their scheduled send time. Pending messages are suppressed if the recipient authorization or link validity changes. Find the original message and delivery attempts in **Activity → Sent document history**.

Use **Custom fields** for additional typed information and **Workflow labels** to set display wording, badge color and the order in filters and record editors. Reports and automation use the original stage keys. Open **Today** for the current schedule and balances. Use the move controls to save your widget order in this browser. Use **Reports** to export a selected time period. Financial totals are available to the owner and managers.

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

### Customer work and payment history

![The job editor shows lifetime invoicing and collections with a timeline of visits, invoices and receipts.](screenshots/customer-job-history.png)

### Work hours and payroll export

![Office staff review job and standalone hours together and can correct entries or download a pay period.](screenshots/work-hours.png)

### Materials and tasks on an assigned job

![The technician can see on-hand materials and the return recorded on this job.](screenshots/field-job-materials.png)

![The technician sees a required task marked done and a supplementary task in progress.](screenshots/field-job-tasks.png)

### Issued invoice view

![The recipient opens a printable view of the original issued invoice.](screenshots/issued-document.png)

### Workflow labels

![The jobs list displays the configured workflow label and color.](screenshots/workflow-labels.png)

### Archive and restore configuration

A service, customer site, piece of equipment, or technician slot cannot be archived while active records depend on it. Fix the active references and try again. In the Archived list, owners and managers can open an eligible configuration record and select **Restore configuration**. Recovered services start unpublished so the owner can review them before listing them again. Historical job and payment records keep their existing lifecycle.

![An owner can restore a previously archived service from its record.](screenshots/configuration-restore.png)

### Attach a batch of photos or PDFs

Open **Activity** and choose multiple files. The existing 4 MB per-file and 20-attachment limits apply. The workspace lists any failed files individually and keeps the uploads that completed. Retry the failed files individually after correcting them.

![Two job photos were added and the unsupported file has its own error message.](screenshots/batch-attachments.png)

### Save the workspace appearance

Use the appearance button in the workspace header to switch between light and dark. The preference is saved for this profile in this browser.

![The Home Service Ops workspace in dark appearance.](screenshots/dark-workspace.png)

## Supported features

- **Intake and estimating**. Public service and quote forms, published services, customer records and contact channels, reusable sites, equipment and projects, service price book, itemized estimates, taxes and fees, and customer approval.
- **Dispatch and field work**. Daily technician board with rescheduling, protected visit slots, separate arrival windows, recurring plans, technician accounts with assigned-job access, snapshotted required service checklists, supplementary job tasks, mobile progress updates and work orders.
- **Time and inventory**. Job timers, standalone hours, audited corrections, pay-period CSV, stocked parts, issue and return movements, transactional availability checks and restricted unit costs.
- **Billing and history**. Stable job and invoice numbers, configurable prefixes and document settings, issued document snapshots, expiring customer links, invoice reminders, Stripe and offline receipts, receipt reversals, overpayment credits and allocations, service and payment history with scoped access.
- **Workspace and reporting**. Typed custom fields, configurable stage labels, archived configuration restore, photo and PDF batch attachments, search by name, site, phone digits or document number, configurable appearance, personal dashboard order, date-filtered reporting and CSV exports.
- **Access and communication**. Private staff workspace and scoped locations and roles, invite-based Supabase email or optional Google sign-in, responsive pages, expiring customer links, activity logs, private attachments, record-level access, Resend email, number-specific consent for two-way Twilio SMS with delivery status and STOP/START, manager review of ambiguous replies, optional forwarding to a business phone, mapped CSV previews and exports, and local provider simulation.

A plan’s **Create next visit** action and the scheduled worker share the plan and due date. They open one visit and advance the plan once. When several cadence dates have passed, one catch-up visit is created and the next date follows the original cadence. An unsettled invoice becomes overdue after its local due day. Automatic reminders consider the due date and a seven-day milestone once each while a balance is collectible. Review a message with unconfirmed delivery before attempting a new send.
