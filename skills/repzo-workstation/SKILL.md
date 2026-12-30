---
name: repzo-workstation
description: Inspect and operate Repzo Workstation through the bundled `repzo` CLI backed by the public REST API. Use for bulk updates, finding and merging duplicate accounts or contacts, CRM records, contacts, accounts, deals, activities, search, timelines, comments, attachments, notifications, approvals, products, pipelines, commerce, reports, appointments, projects, tickets, requests, tags, associations, forms, segments, campaigns, email templates (Unlayer designs or HTML), WhatsApp Flows (in-chat forms, booking, and order Flows), content, import/export jobs, Inbox, chat, voice, call flows (how calls are routed on a number), Accounting (ledger, journal entries, bills, payments, banking, assets, closing, financial reports), HR (employees, contracts, expiring Iqamas and passports, GOSI, Qiwa, wage files), locations, tax rates, product categories, price lists, currencies and exchange rates, payment methods, inventory (stock levels, adjustments, transfers), product suppliers and brands, lead sources, industries, departments, ticket and appointment settings, custom property definitions, automation workflows, KPI goals, commission plans and statements, Send campaigns (email and WhatsApp sends, event-started sends), Send events and event types (recording custom events, tracking), event subscriptions (outbound webhooks), AI Visibility (brand tracking in AI assistants, prompts, citations, recommendations), Drive (workspace files and folders: upload, download, share), print templates (quote and invoice designs), subscriptions, quote actions (send, share link, PDF, convert to invoice), ticket merges, approval requests and workflows, appointment reviews, project tasks, milestones, templates and roles, ads results and creatives, your own mailbox (send and read emails), inbox macros and rules, AI calling campaigns, order refunds and payment links, payments, gift cards, modifiers, loyalty program setup, memberships, appointment rescheduling and checkout, resources, shifts and time off, service bundles, Send templates, sequences, deliveries and suppressions, AI agent approvals, memories and traces, meeting links and online booking, listings, Pulse (team feed, kudos, perks), Radar findings, Content hub pages, team members, invitations, roles and the audit log, campaign/form/segment extras, abandoned checkouts, chat search, saved and scheduled messages, phone numbers and extensions, metadata, agent setup, or API troubleshooting.
---

# Repzo Workstation

Operate Workstation through the `repzo` CLI and public `/api/v1` contract. From the repository, use `npm run repzo --` if the binary is not installed.

## Apply these invariants

1. Read before writing. Resolve the exact record, its current state, and unfamiliar metadata first.
2. Execute only the mutation the user authorized. Never widen a single-record request into a bulk change.
3. Use `repzo metadata <collection>` for workspace IDs and `repzo metadata properties ENTITY_TYPE` for unfamiliar fields. Never guess IDs or property definitions. Fall back to `repzo request GET /metadata/*` only for metadata paths not yet represented in the command catalog.
4. Put custom values under `customProperties`, keyed by stable property name. Use ISO-2 country codes.
5. For mutations, run `--dry-run` first, inspect the method, URL, and body, then repeat with `--yes` only when they match the request.
6. For a mutation that may be retried, add one stable `--idempotency-key` and reuse that exact key only for the same method, path, query, and body.
7. When protecting a read-modify-write, reuse `meta.etag` from the latest `get` as `--if-match`, including its quotes. The CLI strips any proxy-added `W/` prefix; on `412`, re-read instead of overwriting.
8. Re-read every changed record and report its ID and meaningful changes.
9. Paginate deliberately. Use `--all` only when the task requires the complete set.
10. Branch on structured `error.code` or CLI exit code. On `422`, inspect details and metadata instead of guessing.
11. Stay within OpenAPI, scopes, visibility, validation, and audit behavior. If coverage is absent, report the smallest missing public endpoint; never call an internal route.

## Discover the live surface

Use the live contract instead of relying on memory:

```bash
repzo commands --json
repzo inbox conversations --agent --help
repzo openapi --quiet
```

Normal CLI output is `{ ok, data, summary, breadcrumbs, meta }`. Follow breadcrumbs for safe next actions. Use `--agent` or `--quiet` when only response data is needed. Never pass credentials in argv or print them.

## Keep the CLI current

Once at the start of an agent thread, check whether a newer standalone CLI is available:

```bash
repzo upgrade
```

This check is read-only. If `updateAvailable` is `true`, report the current and latest versions and ask the user before running `repzo upgrade --yes`. Never upgrade silently during an unrelated Workstation task. Repository or package-manager installations must be updated through their owning workflow instead.

The CLI refreshes its installed skill after its version changes. After upgrading, run `repzo doctor` to verify the installation, then start a new agent thread so the refreshed skill is loaded before continuing.

## Route to the relevant reference

Read only the references needed for the task:

- Bulk updates across supported record types: [references/bulk-updates.md](references/bulk-updates.md)
- Duplicate accounts or contacts, duplicate suggestions, or merging records: [references/duplicates.md](references/duplicates.md)
- Contacts, accounts, deals, activities, record search, timelines, comments, attachments, tags, associations, lead sources and channels, industries, departments, or custom property definitions: [references/crm-records.md](references/crm-records.md)
- Products, pipelines, stages, price offers, carts, orders, invoices, or line items: [references/sales-commerce.md](references/sales-commerce.md)
- Tickets, projects, appointments, request types, approval queues/decisions, and their settings lists (ticket categories, pending reasons, canned responses, SLA policies, appointment statuses, cancellation reasons, block time types, resource types), and automation workflows and their runs: [references/service-operations.md](references/service-operations.md)
- Chat messages, Markdown, Slack Block Kit blocks, buttons and interactive controls, threads, edits, ephemeral messages, modals, App Home, or idempotent sends: [references/chat-messages.md](references/chat-messages.md)
- Inbox, notifications, voice, Send campaigns (create, test, launch, deliveries, stats), Send events and event types, or event subscriptions (outbound webhooks): [references/communications.md](references/communications.md)
- Campaigns, forms, segments, collections, or articles: [references/marketing-content.md](references/marketing-content.md)
- Email templates in Settings → Email templates, Unlayer designs, or HTML email bodies: [references/email-templates.md](references/email-templates.md)
- WhatsApp Flows: building, editing, syncing, publishing, or test-sending in-chat WhatsApp forms, booking, and order Flows: [references/whatsapp-flows.md](references/whatsapp-flows.md)
- Drive: workspace files and folders, uploading or downloading a file, sharing, Trash: [references/drive.md](references/drive.md)
- Accounting: chart of accounts, journal entries, bills, expenses, payments, banking, assets, landed costs, prepaid expenses, period and year close, opening balances, legal entities, financial reports (trial balance, P&L, balance sheet, aging, general ledger), credit notes and invoice PDFs, and the settings the books use (locations, tax rates, product categories, price lists, currencies, payment methods): [references/accounting.md](references/accounting.md)
- HR: companies, employees (add, change, end), family, contracts, documents to renew, Qiwa status, wages against GOSI's list, and wage protection files: [references/hr.md](references/hr.md)
- Call flows: how calls are routed on a number, building or editing a flow, phone menus, call queues, ringing a contact's owner, setting a flow live: [references/call-flows.md](references/call-flows.md)
- AI Visibility: tracked brand, competitors, prompts, overview, citations, recommendations, drafts, or page checks: [references/ai-visibility.md](references/ai-visibility.md)
- Print templates, subscriptions, quote and invoice actions (send, share link, PDF, convert), order refunds, payments, gift cards, modifiers, ticket merges, approval requests and workflows, appointment reviews, project tasks, milestones, templates and roles, appointment rescheduling and staff schedules, resources, service bundles, loyalty setup, memberships, ads results and creatives, your mailbox, inbox macros and rules, AI calling campaigns, Send templates and sequences, AI agent approvals, memories and traces, meeting links and online booking, listings, Pulse, Radar, Content hub pages, team members, invitations, roles, audit log, campaign/form/segment extras, abandoned checkouts, chat search and scheduled messages, phone numbers and extensions: [references/modules.md](references/modules.md)
- Saved reports, report execution, KPI goals, commissions, imports, or exports: [references/reporting-data.md](references/reporting-data.md)
- Authentication, pagination, errors, retries, scopes, and response envelopes: [references/api.md](references/api.md)

## Set up safely

Set up a named profile interactively, then diagnose it:

```bash
repzo setup agents
repzo auth login --profile work --base-url https://workstation.example.com
repzo profiles use work
repzo doctor
```

`repzo setup agents` installs the shared skill and connects detected Codex and Claude installations; start a new agent thread after setup. Browser login opens Workstation, asks the signed-in user to approve a workspace and scopes, and stores rotating credentials in macOS Keychain when available or a mode-0600 credential file. Use `--token-stdin` only for a Developer App key or CI. `REPZO_TOKEN` and `REPZO_BASE_URL` override profiles for ephemeral sessions.

## Keep reads and mutations distinct

For reads, search narrowly, fetch the selected record, and paginate only as required. For writes, prepare one exact body, preview it in CLI mode, execute once, then verify. Treat sending messages, placing calls, approvals, publishing, archiving, association replacement, tag replacement, exports, and subscription changes as mutations even when they are not CRUD updates.
