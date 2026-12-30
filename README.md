# Repzo CLI

The official standalone command-line interface for Repzo Workstation and AI agents.

## Install

macOS, Linux, or WSL:

```bash
curl -fsSL https://raw.githubusercontent.com/Repzo/repzo-cli/main/scripts/install-repzo-cli.sh | bash
```

Windows PowerShell:

```powershell
irm https://raw.githubusercontent.com/Repzo/repzo-cli/main/scripts/install-repzo-cli.ps1 | iex
```

Then set up your coding agents and authenticate:

```bash
repzo setup agents
repzo auth login
repzo doctor
```

Setup installs two managed skills into detected Codex and Claude homes:

- `$repzo-workstation` for CRM, Inbox, chat, commerce, content, and reporting.
- `$repzo-ai-agents` for creating agents, Playbook, Functions, Knowledge, guidance, procedures, deployments, versions, diagnostics, publishing, and isolated end-to-end agent tests.

Node and npm are not required. The installer downloads the standalone binary for your platform and verifies its SHA-256 checksum. When `cosign` is installed, it also verifies the release's keyless Sigstore signature.

## Use

Discover the complete command surface:

```bash
repzo commands --json
repzo --help
```

Examples:

```bash
repzo contacts list --limit 20
repzo deals get DEAL_ID
repzo chat send CHANNEL_ID --data '{"body":"Hello","bodyFormat":"plain"}' --dry-run
repzo agents get AGENT_ID --json
repzo agents test start AGENT_ID --data '{"sideEffects":"simulate"}' --dry-run
repzo agents functions list AGENT_ID --json
repzo agents playbook validate AGENT_ID --data @playbook.json
```

The CLI defaults to `https://workstation.repzo.com`. Use `--base-url` or `REPZO_BASE_URL` for a different deployment. Mutations require either `--dry-run` or `--yes`. Credentials are accepted through browser login, stdin, or environment variables—never command-line arguments.

Support agents can sign a separate profile in to a customer workspace that has turned on Support access. The browser asks which workspace and which member to act as; the login ends after 8 hours or as soon as the customer turns support access off:

```bash
repzo auth login --support --profile support-acme
repzo contacts list --profile support-acme
```

So a support login can't be confused with your own: it can never be the default profile, any change without `--profile` is refused while it's live, and each command prints where it runs, for example `→ Acme Trading · SUPPORT · acting as sara@acme.com · profile support-acme`. `repzo auth logout --profile support-acme` removes it.

Check whether an installer-managed binary has an update available:

```bash
repzo upgrade
```

The check is read-only. To install an available update and verify the installation:

```bash
repzo upgrade --yes
repzo doctor
```

The upgraded CLI refreshes both installed agent skills automatically. Start a new agent thread afterward so it loads the refreshed skills.

See [Releases](https://github.com/Repzo/repzo-cli/releases) for checksummed binaries for macOS, Linux, and Windows.

## Development

```bash
npm ci
npm run check
npm run build -- --target=bun-darwin-arm64
```

The npm package is private by design. Repzo CLI is distributed only as standalone executables from GitHub Releases.

## Bulk updates

Apply shared changes to 1–500 explicit record IDs:

```bash
repzo contacts bulk-update --data @bulk-update.json --dry-run --idempotency-key contact-rating-batch-1
repzo contacts bulk-update --data @bulk-update.json --yes --idempotency-key contact-rating-batch-1
```

The body is `{ "ids": ["UUID", "UUID"], "updates": { "rating": "warm" } }`. Supported resources: contacts, accounts, deals, activities, projects, tickets, invoices, price-offers, campaigns, and products. Inspect the live OpenAPI for each resource's bulk-editable fields.

The summary reports succeeded/total and failures. HTTP 200 and exit code 0 may include partial failures; inspect `data.failed` and `data.results` and verify successful records. Batches are not atomic. Use separate idempotency keys for separate batches; `--if-match` is unsupported. See the [bulk update skill reference](skills/repzo-workstation/references/bulk-updates.md) for selection and retry guidance.

## Duplicates and merging

Review the workspace's duplicate suggestions for accounts or contacts, then merge records into a primary one:

```bash
repzo accounts duplicates list --limit 20
repzo accounts merge preview --data @merge.json
repzo accounts merge --data @merge.json --yes --idempotency-key merge-acme-1
```

The body is `{ "primaryId": "UUID", "mergeIds": ["UUID"], "properties": { "phone": "UUID" }, "versions": { … } }`. `merge preview` runs the full merge and rolls it back, so it needs no `--yes`; send its `versions` with the real merge so a record that changed in between fails with 409. Merged records are archived and there is no unmerge. `repzo accounts duplicates reject <id>` marks a suggestion as not a duplicate. See the [duplicates skill reference](skills/repzo-workstation/references/duplicates.md).

## Email templates

Create and edit the reusable email templates in Settings → Email templates. Send an Unlayer design and the server builds the HTML, or send your own HTML and the server wraps it in a one-block design so the editor can still open it:

```bash
repzo email-templates create --data '{"name":"Welcome","subject":"Hi {{contact.firstName}}","designJson":{…}}' --dry-run
repzo email-templates create --data '{"name":"Order shipped","bodyHtml":"<table role=\"presentation\">…</table>"}' --dry-run
repzo email-templates update TEMPLATE_ID --data @change.json --if-match '"ETAG"' --yes
repzo email-templates clone TEMPLATE_ID --data '{"name":"Welcome (copy)"}' --yes
```

The server builds HTML only for text, heading, button, divider, image, and html blocks, and rejects other block types with 422. Pass the `meta.etag` from `get` as `--if-match` so an edit made in the editor meanwhile is not overwritten. See the [email templates skill reference](skills/repzo-workstation/references/email-templates.md) for a full design and an HTML example.

## Accounting

Everything in the Accounting workspace, with the same permissions and rules:

```bash
repzo accounting access
repzo accounting reports trial-balance --query from=2026-01-01 --query to=2026-10-31
repzo accounting journal-entries create --data @entry.json --dry-run
repzo accounting journal-entries post ENTRY_ID --yes
repzo accounting bills list --query status=open
repzo invoices returns create INVOICE_ID --data '{"reason":"Damaged"}' --dry-run
```

Creating or editing a document saves a draft. Posting, cancelling, reversing and closing change the books and need `--yes`. Add `--query entityId=ID` to work in a legal entity other than your default. Accounting needs a browser login (`repzo auth login`) and Accounting access; API keys can't use it.

## HR

Employees, their family and contracts, papers to renew, and the Saudi checks (Qiwa status, wages against GOSI's list, wage protection files):

```bash
repzo hr companies list
repzo hr employees create --data @employee.json --dry-run
repzo hr documents expiring --query entityId=ENTITY_ID --query state=soon
repzo hr gosi compare --query entityId=ENTITY_ID --query show=different
repzo hr wage-files check PAY_RUN_ID
```

ID numbers, passports and IBANs can be saved, but only their last 4 characters are ever shown. HR needs a browser login, the HR add-on and an HR role; run `repzo auth login` again if you signed in before HR was added. Approving and paying a pay run stay in the app.

## Call flows

Build the steps that decide what happens when someone calls a number, the same flows as the web builder:

```bash
repzo voice channels
repzo voice flows list --query channelAccountId=CHANNEL_ID
repzo voice flows create --data @flow.json --dry-run
repzo voice flows validate FLOW_ID
repzo voice flows publish FLOW_ID --data '{"revision":"REVISION"}' --dry-run
repzo voice flows activate FLOW_ID --data '{"revision":"REVISION"}' --dry-run
```

Creating and editing only save a draft. Publishing a live flow or setting a flow live changes real calls straight away, so both need `--yes`. Call flows need a browser login (`repzo auth login`) and the permission to manage call settings; API keys can't use them.

## Drive

Work with the files and folders in Drive as yourself. You see and change exactly what you can in the web app:

```bash
repzo drive folders create --data '{"name":"Clients"}' --dry-run
repzo drive files upload ./contract.pdf --query parentId=FOLDER_ID --yes
repzo drive files list --query parentId=FOLDER_ID
repzo drive files download FILE_ID --output ./downloads
repzo drive folders share FOLDER_ID --data '{"sharedWithUserId":"USER_ID","permission":"edit"}' --dry-run
repzo drive files trash FILE_ID --yes
```

Drive needs a browser login (`repzo auth login`), because files belong to people; API keys can't use it. Files over 25 MB go straight to storage automatically. `delete` is permanent and only works on something already in Trash. Sharing with an email address sends a real email with a link that opens the file without an account. See the [Drive skill reference](skills/repzo-workstation/references/drive.md).

## AI Visibility

Work with every tab of Marketing → AI Visibility: read how AI assistants talk about your brand, and manage what's tracked and what to do about it:

```bash
repzo ai-visibility overview --query from=2026-10-01 --query to=2026-10-31
repzo ai-visibility citations --query engine=chatgpt
repzo ai-visibility settings update --data '{"monthlyBudgetUsd":50}' --dry-run
repzo ai-visibility competitors create --data '{"name":"Zoho","domain":"zoho.com"}' --dry-run
repzo ai-visibility prompts create --data '{"prompts":[{"text":"Best CRM for clinics in Riyadh","locale":"en"}]}' --dry-run
repzo ai-visibility prompts update PROMPT_ID --data '{"active":false}' --yes
repzo ai-visibility recommendations list --query status=active
repzo ai-visibility recommendations update REC_ID --data @rec-change.json --dry-run
```

The overview and citations numbers are calculated from tracked answers, so you change them by changing the brand, competitors, and prompts. `prompts suggest`, `prompts translate`, `prompts run`, `recommendations generate`, and `recommendations draft` charge the AI balance. These commands need the `ai_visibility:read` / `ai_visibility:write` scopes, so log in again with `repzo auth login` if you signed in before this version. See the [AI Visibility skill reference](skills/repzo-workstation/references/ai-visibility.md).

## WhatsApp Flows

Build and edit the in-chat WhatsApp forms (lead capture, surveys, booking, and ordering) on a WhatsApp channel. Start from a ready-made starter, save a draft, and sync it to Meta when it's ready:

```bash
repzo inbox whatsapp-channels list
repzo inbox whatsapp-flows starters
repzo inbox whatsapp-flows create --data @flow.json --dry-run
repzo inbox whatsapp-flows update FLOW_ID --data '{"revision":3,"name":"Lead form"}' --yes
repzo inbox whatsapp-flows sync FLOW_ID --yes
repzo inbox whatsapp-flows send-test FLOW_ID --data '{"to":"+962790000000","body":"Try our form","cta":"Open form"}' --yes
```

Each Flow response lists `problems` that would stop the sync. Updates need the `revision` from your last read, and published Flows are locked, so duplicate one to change it. See the [WhatsApp Flows skill reference](skills/repzo-workstation/references/whatsapp-flows.md).

## Send campaigns

Build email and WhatsApp campaigns as drafts, test them, and launch them. Look up sender, subscription, segment, template, and event ids first:

```bash
repzo send brands list
repzo send subscription-types list
repzo send campaigns create --data @campaign.json --dry-run
repzo send campaigns test CAMPAIGN_ID --data '{"identifier":"you@example.com"}' --yes
repzo send campaigns skip-preview CAMPAIGN_ID
repzo send campaigns launch CAMPAIGN_ID --yes
repzo send campaigns deliveries CAMPAIGN_ID --query 'status=bounced'
```

`emailTemplateId` copies a saved email template into the campaign. An event-started send needs `"mode":"continuous"`, `"triggerType":"event"`, and `triggerConfig.eventName`. Transactional and system sends have no audience; marketing and sales need `segmentId` or `audienceFilters` (`repzo send audience estimate` counts matches without `--yes`). Launch returns status `pending_approval` when an approver must run `send campaigns approve`. `pause`, `resume`, `complete`, `archive`, `clone`, `reject`, `update`, and `delete` cover the rest of the lifecycle. These commands need the `send:read` / `send:write` scopes. See the [communications skill reference](skills/repzo-workstation/references/communications.md#send-campaigns).

## Send events

Record what contacts, accounts, deals, and tickets do (for example `plan_upgraded`) so event-triggered campaigns, goals, segments, and timelines can use it. Send many events with one batch call; the API allows 120 requests per minute:

```bash
repzo send event-types list --query 'status=active'
repzo send event --data '{"name":"plan_upgraded","email":"maya@example.com","properties":{"plan":"pro"},"dedupeKey":"inv-1042"}' --dry-run
repzo send events batch --data @events.json --yes
repzo send events list --query 'name=plan_upgraded' --limit 50
repzo send event-types update plan_upgraded --data '{"archived":true}' --yes
```

A batch is `{ "events": [ … ] }` with up to 500 events. HTTP 200 can still include rejected events, so check `rejected` and `results`. A repeat with the same name and `dedupeKey` is not recorded twice, and recorded events can't be edited or deleted. These commands need the `tracking:read` / `tracking:write` scopes (`send:*` keys still work). See the [communications skill reference](skills/repzo-workstation/references/communications.md#send-events).
