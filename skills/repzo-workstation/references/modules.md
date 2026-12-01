# Modules and record actions

Whole modules and the actions on existing records that the web screens offer. Every command below follows the usual rules: read first, `--dry-run` before a change, re-read after. Run `repzo <family> <action> --help` for the exact inputs; each command's help lists the permission it needs.

Some commands do real work outside the CRM. Say so to the user and get a clear go-ahead before running them:

- Sending: `repzo price-offers send-email`, `repzo emails send`, `repzo tickets feedback send`, `repzo send deliveries retry`, `repzo inbox-macros use` (applies the macro's actions; send its text with `repzo inbox conversations reply`).
- Calling and money: `repzo voice-campaigns single-call`, `repzo voice-campaigns status` (starting places real calls), `repzo orders refund` (a card refund returns real money).
- Outside parties: `repzo invoices zatca submit` (files with the Saudi tax authority), `repzo send templates submit-whatsapp` (sends to Meta for approval), `repzo agents approvals approve` (runs the held tool).

## Print templates

The designs quotes, invoices, contracts and requests print with.

1. `repzo print-templates list --query type=price_offer`, then `repzo print-templates get <id>` for the whole design (`content`).
2. To redesign, change the `content` document and send all of it back with `repzo print-templates update <id> --data @template.json`. `content.blocks` is the page top to bottom; each block keeps its `id`. `repzo print-templates blocks` lists the block types and their settings (`attrs`); `repzo print-templates starters` gives ready layouts.
3. Changing a built-in template saves your own copy (the answer has the new `id`). `repzo print-templates clone <id>` copies one, optionally to another document type; `repzo print-templates set-default <id>` makes it the default for its type.

## Quotes, invoices and subscriptions

- Quotes: `repzo price-offers share-link` (the customer signing link), `repzo price-offers events` (who viewed or signed), `repzo price-offers preview`, `repzo price-offers pdf`, and `repzo price-offers document-content get|update|reset` for one quote's own wording.
- Turn an accepted quote into an invoice with `repzo invoices from-price-offer <priceOfferId>`. Invoices also have `repzo invoices template`, `repzo invoices preview`, `repzo invoices report` and document content.
- Subscriptions (recurring billing): `repzo subscriptions list|get|create|update|delete`, plus `pause`, `resume`, `cancel`, `keep` and `summary`. `repzo subscriptions draft-from-price-offer <priceOfferId>` returns a ready body for `create`.
- Bulk owner changes and deletes: `repzo price-offers bulk-assign`, `repzo invoices bulk-delete`, `repzo activities bulk-assign` and the like take explicit ids (up to 500) and run in the background.
- Activity reminders: `repzo activities reminders list|create|delete`, and `repzo activities reminders mine`.

## Orders, payments, gift cards and modifiers

- Orders: `repzo orders refund-options` before `repzo orders refund`, `repzo orders mark-paid`, `repzo orders payment-link`, `repzo orders status-link`, `repzo orders returns`, and cash on delivery with `repzo orders fulfillments cod collect|settle`.
- Payments: `repzo payments list|get|delete` and `repzo payments report`.
- Gift cards: `repzo gift-cards list|get|create|adjust|void`, `repzo gift-cards lookup` by code, `repzo gift-cards store-credit get` for a contact.
- Product modifiers: `repzo modifiers list|get|create|update|delete`, and a product's with `repzo products modifiers get|set`.

## Service: tickets, approvals and reviews

- Tickets: `repzo tickets conversation` tells you which inbox conversation to reply in. Merging: `repzo tickets merge-candidates`, `repzo tickets merge`, `repzo tickets merges`, `repzo tickets merges undo`. Duplicates: `repzo tickets check-duplicates` (then `check-duplicates get` with the job id), `repzo tickets merge-duplicates`.
- Approvals: submit a quote or request with `repzo approval-requests create`, follow yours with `repzo approval-requests mine`, and resubmit with `repzo approval-requests resubmit`. Decide pending ones with `repzo approvals`. Set up the steps with `repzo approval-workflows` and `repzo approval-workflows nodes`.
- Appointment reviews: `repzo appointment-reviews list|get|reply|update|delete` and `repzo appointment-reviews automation get|setup`.

## Projects

- Tasks: `repzo projects jobs <projectId>`, `repzo milestones jobs create <milestoneId>`, then `repzo project-jobs get|update|complete|delete`.
- Milestones: `repzo projects milestones <projectId>`, `repzo projects milestones create`, `repzo milestones update|approve|delete`.
- Templates: `repzo project-templates` (with `milestones create`), `repzo milestone-templates tasks create`, `repzo task-templates update|delete`, and start a project from one with `repzo projects from-template`.
- Roles: `repzo project-roles` and `repzo project-roles members add`, and per project `repzo projects role-assignments create`.

## Appointments and schedules

- `repzo appointments reschedule-preview` before `repzo appointments reschedule`, `repzo appointments checkout`, `repzo appointments services set`, `repzo appointments contacts get <contactId>`, `repzo appointments users`.
- Bookable resources: `repzo resources`. Service bundles: `repzo service-bundles`.
- Staff time: `repzo shifts`, `repzo shift-schedules`, `repzo time-offs`, `repzo block-times`, `repzo closing-periods`, and free time with `repzo user-availability get`.

## Loyalty and memberships

- Program setup: `repzo loyalty program get|update`, `repzo loyalty tiers`, `repzo loyalty rewards`, `repzo loyalty earn-rules`, `repzo loyalty campaigns`, `repzo loyalty challenges`, `repzo loyalty locations`, `repzo loyalty wallet-config get|update`, and `repzo loyalty overview|analytics`.
- Memberships: `repzo membership-plans` for the plans; `repzo memberships list|get|activity|redeem|status` for sold ones. New memberships are sold through checkout, not here.

## Ads

- Results: `repzo ads campaigns list --query startDate=2026-11-24 --query endDate=2026-11-30` gives spend, results and rates per campaign plus a `summary` of totals. Drill in with `repzo ads campaigns get`, `repzo ads sets list`, `repzo ads list` and `repzo ads get`. Money is in each ad account's own currency.
- `repzo ads sync` then `repzo ads sync-status`; `repzo ads metric-settings get|update` for what counts as a qualified or converted lead.
- Campaign creatives and budget: `repzo campaigns creatives list|create`, `repzo campaign-creatives submit|approve|reject|revision`, `repzo campaigns budget-items list|create`, `repzo campaign-budget-items update|delete` (deleting a budget line is permanent).

## Your mailbox

These run as you, from your own connected Gmail, Outlook or IMAP mailbox: browser login only.

- `repzo emails mailboxes`, then `repzo emails send` (link it to a contact or record so it shows on their timeline).
- `repzo emails list --query contactId=ID`, `repzo emails get`, `repzo emails threads get`, `repzo emails mark-read`, `repzo emails sharing get|add|remove`, `repzo emails sync`.
- Template folders: `repzo email-templates folders`, and `repzo email-templates recipient-context` for the values a template's tokens need.

## Inbox automation and AI calling

- Macros: `repzo inbox-macros` (with `folders`, `duplicate`, `use`). Rules: `repzo inbox-rules list|templates|create|status|delete`.
- AI calling campaigns: `repzo voice-campaigns create`, `repzo voice-campaigns targets add`, `repzo voice-campaigns readiness`, then `repzo voice-campaigns status` to start. `repzo voice-campaigns quote` prices a call without placing it; `repzo voice-campaigns calls` reads results.

## Send and AI agents

- Send: `repzo send templates`, `repzo send series` (sequences, with `launch`, `pause` and `enrollments`), `repzo send deliveries`, `repzo send suppressions`, `repzo send brands`, `repzo send domains`, `repzo send webhooks`, `repzo send approval-policies`, `repzo send org-settings`.
- AI agents: `repzo agents approvals list|approve|reject`, `repzo agents handoffs list`, `repzo agents memories list|forget`, `repzo agents traces list|get`, `repzo agents suggestions list`, `repzo agents model-options`.

## Booking pages and online booking

- Meeting links (booking pages people use to book time with you or a team): `repzo meeting-links list|get|create|update|delete`, `repzo meeting-links readiness` before sharing, `repzo meeting-links teams`, each member's hours with `repzo meeting-links schedules get|update`, and booked meetings with `repzo meeting-links calendar` and `repzo meeting-links bookings get|retry`.
- Online booking (the appointments booking site): `repzo booking portal get|update`, `repzo booking links` (share links and QR codes), `repzo booking banners` (with `reorder`, `duplicate`, `publish`).

## Listings and Pulse

- Listings (properties for sale or rent): `repzo listings list|get|create|update|delete`.
- Pulse (the team feed): `repzo pulse feed`, `repzo pulse posts create` (notifies the team), `repzo pulse kudos give`, `repzo pulse leaderboard`, `repzo pulse perks` and `repzo pulse redemptions`. Posting, reacting and giving kudos run as you: browser login only.

## Radar and the Content hub

- Radar (automatic warnings about records): `repzo radar findings list|get`, then `acknowledge`, `snooze`, `resolve` or `dismiss`. Templates: `repzo radar templates` (with `preview`, `activate`, `pause`, `run`), and `repzo radar catalog` for ready-made ones.
- Content hub sites: `repzo content pages`, `repzo content templates apply`, and groups, reordering and versions of articles under `repzo content`.

## Team, roles and audit log

These change who can do what in the workspace. Confirm each change with the user, and run them with a browser login (app keys are refused).

- Members: `repzo members list|get|update`, `repzo members set-visibility`, `repzo members remove` (optionally hand their records to someone else), and roles with `repzo members roles`.
- Invitations: `repzo invitations list|send|resend|delete` (sending emails the person).
- Roles: `repzo roles list|get|create|update|delete`, with permissions by name from `repzo permissions list`. Nobody can grant a permission they don't hold.
- Record history: `repzo audit-logs list` for who changed what on a record.

## Campaigns, forms, segments and store extras

- Campaigns: `repzo campaigns clone`, `repzo campaigns templates list`, `repzo campaigns stats`, `repzo campaigns timeline`.
- Forms: `repzo forms duplicate`, `repzo forms fields set`, `repzo forms stats`, `repzo forms submissions`.
- Segments: `repzo segments members list`, `repzo segments fields get`, `repzo segments templates list`.
- Store: `repzo commerce overview`, `repzo commerce analytics`, `repzo commerce abandoned-checkouts list|get` (recovery link and email; the email is real).

## Chat and voice extras

- Chat (runs as you): `repzo chat search messages`, `repzo chat saved list`, `repzo chat scheduled list`, `repzo chat drafts list`, `repzo chat unread`, `repzo chat activity list`, and channel management under `repzo chat channels`.
- Voice settings: `repzo voice numbers list|available|purchase` (buying a number costs money; it needs `acknowledgeCharges: true` and the user's go-ahead), `repzo voice extensions list`, `repzo voice users get|update`, `repzo voice directory`, `repzo voice usage`.
