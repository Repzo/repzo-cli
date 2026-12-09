#!/usr/bin/env node

import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import { constants as fsConstants, createReadStream, createWriteStream } from "node:fs";
import {
	access,
	chmod,
	cp,
	lstat,
	mkdir,
	readFile,
	readdir,
	realpath,
	rename,
	rm,
	stat,
	symlink,
	writeFile,
} from "node:fs/promises";
import http from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { homedir, hostname } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { EMBEDDED_SKILLS } from "../lib/embedded-skill.generated.mjs";
import { ACCOUNTING_COMMANDS } from "../lib/accounting-commands.generated.mjs";
import { SETTINGS_COMMANDS } from "../lib/settings-commands.generated.mjs";
import { MODULE_COMMANDS } from "../lib/module-commands.generated.mjs";
import { setMacOSKeychainCredential } from "../lib/macos-keychain.mjs";

const execFileAsync = promisify(execFile);
const CLI_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RELEASE_REPOSITORY = "Repzo/repzo-cli";
const RELEASE_TAG_PREFIX = "v";
const RELEASE_SIGNING_REPOSITORY = "Repzo/repzo-cli";
const RELEASE_SIGNING_WORKFLOW = "release.yml";
const RELEASE_SIGNING_TAG_PREFIX = "v";
const SKILL_NAMES = Object.freeze(["repzo-workstation", "repzo-ai-agents"]);
const SKILL_VERSION_FILE = ".installed-version";
const SKILL_MANAGED_FILE = ".repzo-managed";
const COMPILED_VERSION =
	typeof REPZO_CLI_VERSION === "string" ? REPZO_CLI_VERSION : null;
const STANDALONE_BUILD =
	typeof REPZO_STANDALONE === "boolean" && REPZO_STANDALONE;
const DEFAULT_ORIGIN = "https://workstation.repzo.com";
const CONFIG_DIR =
	process.env.REPZO_CONFIG_DIR ||
	join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "repzo");
const PROFILE_FILE = join(CONFIG_DIR, "profiles.json");
const SECRET_FILE = join(CONFIG_DIR, "credentials.json");
const KEYCHAIN_SERVICE = "com.repzo.workstation.cli";
const CLI_OAUTH_CLIENT_ID = "repzo-cli";
const CLI_OAUTH_CALLBACK_PATH = "/oauth/callback";
const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);
const EXIT_CODES = Object.freeze({
	usage: 1,
	not_found: 2,
	auth: 3,
	forbidden: 4,
	rate_limit: 5,
	network: 6,
	api: 7,
	ambiguous: 8,
});
const EXIT_CODE_HELP = Object.freeze({
	0: "success",
	1: "usage",
	2: "not_found",
	3: "auth",
	4: "forbidden",
	5: "rate_limit",
	6: "network",
	7: "api",
	8: "ambiguous",
});
const GLOBAL_FLAGS = Object.freeze([
	{ name: "--profile", type: "string", description: "Use a named profile." },
	{
		name: "--no-browser",
		type: "boolean",
		description: "Print the login URL instead of opening it.",
	},
	{
		name: "--support",
		type: "boolean",
		description: "Support agents: sign a separate profile in to a customer workspace that allows support access.",
	},
	{
		name: "--query",
		type: "key=value",
		repeatable: true,
		description: "Add a query parameter.",
	},
	{ name: "--page", type: "number", description: "Fetch one offset page." },
	{
		name: "--limit",
		type: "number",
		description: "Limit the response page size.",
	},
	{ name: "--all", type: "boolean", description: "Fetch all available pages." },
	{
		name: "--data",
		type: "json|@file|@-",
		description: "Supply a JSON request body.",
	},
	{
		name: "--dry-run",
		type: "boolean",
		description: "Preview a mutation without sending it.",
	},
	{
		name: "--yes",
		type: "boolean",
		description: "Confirm and send a mutation.",
	},
	{
		name: "--idempotency-key",
		type: "string",
		description: "Make a mutation retry-safe with a stable caller-generated key.",
	},
	{
		name: "--if-match",
		type: "string",
		description: "Apply a direct record mutation only if its latest ETag still matches.",
	},
	{
		name: "--json",
		type: "boolean",
		description: "Return the full JSON envelope.",
	},
	{
		name: "--quiet",
		type: "boolean",
		description: "Return only response data.",
	},
	{
		name: "--agent",
		type: "boolean",
		description: "Return raw non-interactive agent output.",
	},
	{
		name: "--compact",
		type: "boolean",
		description: "Print JSON without indentation.",
	},
	{
		name: "--no-retry",
		type: "boolean",
		description: "Disable transient request retries.",
	},
	{
		name: "--output",
		type: "string",
		description: "Where a download command saves the file.",
	},
]);

const AGENT_TARGETS = Object.freeze({
	codex: {
		binary: "codex",
		home: () => process.env.CODEX_HOME || join(homedir(), ".codex"),
	},
	claude: {
		binary: "claude",
		home: () => process.env.CLAUDE_HOME || join(homedir(), ".claude"),
	},
});

let SKILL_REFRESH_RESULT = null;

let OUTPUT_OPTIONS = {
	agent: process.argv.includes("--agent"),
	compact: process.argv.includes("--compact"),
	json: process.argv.includes("--json"),
	quiet: process.argv.includes("--quiet"),
};
let OUTPUT_POSITIONALS = [];
let OUTPUT_CONTEXT = null;
// Where the current command runs (workspace + member), echoed in the output so
// a support login can't be mistaken for the agent's own.
let OUTPUT_TARGET = null;
let TARGET_ANNOUNCED = false;
const RESPONSE_META = new WeakMap();

const CRUD_RESOURCES = [
	["accounts", "/accounts"],
	["activities", "/activities"],
	["appointments", "/appointments"],
	["campaigns", "/campaigns"],
	["carts", "/carts"],
	["contacts", "/contacts"],
	["deals", "/deals"],
	["email-templates", "/email-templates"],
	["forms", "/forms"],
	["invoices", "/invoices"],
	["line-items", "/line-items"],
	["orders", "/orders"],
	["price-offers", "/price-offers"],
	["products", "/products"],
	["projects", "/projects"],
	["request-types", "/request-types"],
	["requests", "/requests"],
	["segments", "/segments"],
	["tags", "/tags"],
	["tickets", "/tickets"],
	["collections", "/content/collections"],
	["articles", "/content/articles"],
];

const EMAIL_TEMPLATE_BODY_GOTCHAS = [
	"Body: { name, subject?, designJson?, bodyHtml? }. designJson is the Unlayer design the Settings → Email templates editor opens.",
	"Send designJson without bodyHtml and the server builds the HTML; it supports only text, heading, button, divider, image, and html blocks and returns 422 for others.",
	"Send bodyHtml without designJson and the server wraps it in a one-block design so the editor can still open it.",
];
const CRUD_GOTCHAS = {
	"email-templates": {
		create: EMAIL_TEMPLATE_BODY_GOTCHAS,
		update: [...EMAIL_TEMPLATE_BODY_GOTCHAS, "Get the template first and pass its meta.etag as --if-match so an edit made in the editor meanwhile is not overwritten."],
		list: ["Items are summaries without bodyHtml or designJson; get one template for those. Search names with --query q=TEXT."],
	},
};

const COMMANDS = [];
function command(tokens, method, path, description, options = {}) {
	COMMANDS.push({ tokens, method, path, description, ...options });
}
for (const [resource, path] of CRUD_RESOURCES) {
	const gotchas = (action) => (CRUD_GOTCHAS[resource]?.[action] ? { gotchas: CRUD_GOTCHAS[resource][action] } : {});
	command([resource, "list"], "GET", path, `List ${resource}.`, {
		pagination: "offset",
		...gotchas("list"),
	});
	command(
		[resource, "get"],
		"GET",
		`${path}/{id}`,
		`Get one ${resource} record.`,
		{ args: ["id"] },
	);
	command([resource, "create"], "POST", path, `Create a ${resource} record.`, {
		body: true,
		...gotchas("create"),
	});
	command(
		[resource, "update"],
		"PATCH",
		`${path}/{id}`,
		`Update a ${resource} record.`,
		{ args: ["id"], body: true, ...gotchas("update") },
	);
	command(
		[resource, "delete"],
		"DELETE",
		`${path}/{id}`,
		`Delete a ${resource} record.`,
		{ args: ["id"] },
	);
}

for (const resource of [
	"contacts", "accounts", "deals", "activities", "projects", "tickets",
	"invoices", "price-offers", "campaigns", "products",
]) {
	command([resource, "bulk-update"], "POST", `/${resource}/bulk-update`,
		`Apply the same updates to 1–500 ${resource} IDs; inspect per-record failures.`, { body: true });
}

const MERGE_BODY_GOTCHA =
	"Body: { primaryId, mergeIds: [1–4 IDs], properties?: { field: recordId }, customProperties?: { name: recordId }, versions?: { recordId: version } }.";
for (const resource of ["accounts", "contacts"]) {
	command([resource, "duplicates", "list"], "GET", `/${resource}/duplicates`,
		`List suggested duplicate ${resource} pairs with both full records and their versions.`, {
			pagination: "offset",
			gotchas: ["Filter with --query status=pending|rejected, --query reason=email|phone|domain|name|rule:RULE_ID, and --query q=TEXT. Default lists every reason."],
		});
	command([resource, "duplicates", "scan"], "POST", `/${resource}/duplicates/scan`,
		`Queue a fresh duplicate scan of ${resource}; poll duplicates list for scan.status.`);
	command([resource, "duplicates", "reject"], "POST", `/${resource}/duplicates/{id}/reject`,
		"Mark a duplicate suggestion as not a duplicate so scans stop suggesting it.", { args: ["id"] });
	command([resource, "merge", "preview"], "POST", `/${resource}/merge/preview`,
		`Preview merging ${resource} into a primary record; runs every check, saves nothing.`, {
			body: true,
			mutation: false,
			gotchas: [MERGE_BODY_GOTCHA, "Returns the resulting record, value sources, movedRecords, and current versions to send with the merge."],
		});
	command([resource, "merge"], "POST", `/${resource}/merge`,
		`Merge 1–4 ${resource} into a primary record. Merged records are archived; there is no unmerge.`, {
			body: true,
			gotchas: [
				MERGE_BODY_GOTCHA,
				`Run ${resource} merge preview with the same body first, then send its versions so a changed record fails with 409.`,
				"Unpicked properties keep the primary's value; the primary's empty values are filled from the merged records.",
			],
		});
}

for (const name of [
	"countries",
	"users",
	"pipelines",
	"industries",
	"lead-sources",
	"lead-channels",
	"departments",
	"locations",
	"appointment-statuses",
	"cancellation-reasons",
	"tax-rates",
	"price-lists",
	"product-categories",
	"product-suppliers",
	"product-brands",
	"project-templates",
	"approval-workflows",
])
	command(
		["metadata", name],
		"GET",
		`/metadata/${name}`,
		`List ${name.replaceAll("-", " ")} reference values.`,
	);
command(
	["metadata", "properties"],
	"GET",
	"/metadata/properties/{entityType}",
	"Describe system and custom properties for a public entity type.",
	{ args: ["entityType"] },
);

command(["search", "records"], "GET", "/search", "Search records across granted CRM resources.");
command(["timeline", "list"], "GET", "/timeline", "List timeline events for one CRM record.");
command(["timeline", "sources"], "GET", "/timeline/sources", "List available timeline event sources.");
command(["comments", "list"], "GET", "/comments/{entityType}/{entityId}", "List comments on one CRM record.", {
	args: ["entityType", "entityId"],
	pagination: "offset",
});
command(["comments", "create"], "POST", "/comments/{entityType}/{entityId}", "Add a comment to one CRM record.", {
	args: ["entityType", "entityId"],
	body: true,
});
command(["comments", "update"], "PATCH", "/comments/{id}", "Update one of your comments.", {
	args: ["id"],
	body: true,
});
command(["comments", "delete"], "DELETE", "/comments/{id}", "Delete one of your comments.", {
	args: ["id"],
});
command(["notifications", "list"], "GET", "/notifications", "List your notifications.", { pagination: "offset" });
command(["notifications", "unread-count"], "GET", "/notifications/unread-count", "Count your unread notifications.");
command(["notifications", "read"], "POST", "/notifications/{id}/read", "Mark one of your notifications read.", {
	args: ["id"],
});
command(["notifications", "read-all"], "POST", "/notifications/read-all", "Mark all your notifications read.");
command(["notifications", "dismiss"], "POST", "/notifications/{id}/dismiss", "Dismiss one of your notifications.", {
	args: ["id"],
});
command(["approvals", "pending"], "GET", "/approvals/pending", "List approval requests awaiting your decision.", { pagination: "offset" });
command(["approvals", "get"], "GET", "/approvals/{id}", "Get an approval request.", { args: ["id"] });
command(["approvals", "approve"], "POST", "/approvals/{id}/approve", "Approve a request awaiting your decision.", { args: ["id"], body: true });
command(["approvals", "reject"], "POST", "/approvals/{id}/reject", "Reject a request awaiting your decision.", { args: ["id"], body: true });
command(["media", "list"], "GET", "/media/{entityType}/{entityId}", "List attachments on one CRM record.", { args: ["entityType", "entityId"], pagination: "offset" });
command(["media", "upload"], "POST", "/media/{entityType}/{entityId}", "Upload a private attachment to one CRM record.", {
	args: ["entityType", "entityId", "file"],
	file: true,
	fileArg: 2,
});
command(["media", "url"], "GET", "/media/{id}/url", "Create a short-lived attachment download URL.", { args: ["id"] });
command(["media", "delete"], "DELETE", "/media/{id}", "Delete one CRM record attachment.", { args: ["id"] });
command(["price-offers", "items", "list"], "GET", "/price-offers/{id}/items", "List price offer line items and totals.", { args: ["id"] });
command(["price-offers", "items", "replace"], "PUT", "/price-offers/{id}/items", "Atomically replace price offer line items and recalculate totals.", { args: ["id"], body: true });
command(["invoices", "open"], "POST", "/invoices/{id}/open", "Open a draft invoice through its guarded workflow.", { args: ["id"] });
command(["invoices", "void"], "POST", "/invoices/{id}/void", "Void an invoice through its guarded workflow.", { args: ["id"] });
command(["invoices", "payments", "create"], "POST", "/invoices/{id}/payments", "Record a payment on an invoice.", {
	args: ["id"],
	body: true,
	gotchas: ["Body: { amount, paymentMethod (cash, bank_transfer, credit_card, check, online, other) or customPaymentMethodId, paymentDate?, referenceNumber?, notes? }. paymentDate can be in the past when moving history in. A payment above the amount due is refused. List an invoice's payments with repzo invoices payments list INVOICE_ID."],
});
command(["invoices", "returns", "create"], "POST", "/invoices/{id}/returns", "Create a credit note for an invoice.", {
	args: ["id"],
	body: true,
	gotchas: ["Body: { reason, items?: [{ invoiceItemId, quantity }] }. Leave items out to credit the whole invoice. The credit note is created open and reverses the revenue, tax and stock of what came back."],
});
command(["invoices", "pdf"], "GET", "/invoices/{id}/pdf", "Download an invoice as a PDF.", {
	args: ["id"],
	download: true,
	gotchas: ["--output PATH sets where it goes; default is the invoice's file name in the current folder. --query templateId=ID picks a print template; --query original=true ignores this invoice's customizations."],
});

command(["pipelines", "list"], "GET", "/pipelines", "List pipelines.", {
	pagination: "offset",
});
command(["pipelines", "get"], "GET", "/pipelines/{id}", "Get a pipeline.", {
	args: ["id"],
});
command(["pipelines", "create"], "POST", "/pipelines", "Create a pipeline.", {
	body: true,
});
command(
	["pipelines", "update"],
	"PATCH",
	"/pipelines/{id}",
	"Update a pipeline.",
	{ args: ["id"], body: true },
);
command(
	["pipelines", "delete"],
	"DELETE",
	"/pipelines/{id}",
	"Delete a pipeline.",
	{ args: ["id"] },
);
for (const [verb, method] of [
	["list", "GET"],
	["create", "POST"],
])
	command(
		["pipelines", "stages", verb],
		method,
		"/pipelines/{pipelineId}/stages",
		`${verb === "list" ? "List" : "Create"} pipeline stages.`,
		{ args: ["pipelineId"], body: method === "POST" },
	);
for (const [verb, method] of [
	["get", "GET"],
	["update", "PATCH"],
	["delete", "DELETE"],
])
	command(
		["pipelines", "stages", verb],
		method,
		"/pipelines/{pipelineId}/stages/{stageId}",
		`${verb[0].toUpperCase()}${verb.slice(1)} a pipeline stage.`,
		{ args: ["pipelineId", "stageId"], body: method === "PATCH" },
	);

for (const [verb, method] of [
	["list", "GET"],
	["create", "POST"],
])
	command(
		["reports", verb],
		method,
		"/reports",
		`${verb === "list" ? "List" : "Create"} saved reports.`,
		{
			body: method === "POST",
			pagination: method === "GET" ? "offset" : undefined,
		},
	);
for (const [verb, method] of [
	["get", "GET"],
	["update", "PATCH"],
	["delete", "DELETE"],
])
	command(
		["reports", verb],
		method,
		"/reports/{id}",
		`${verb[0].toUpperCase()}${verb.slice(1)} a saved report.`,
		{ args: ["id"], body: method === "PATCH" },
	);
command(
	["reports", "execute"],
	"POST",
	"/reports/execute",
	"Execute a validated aggregate report.",
	{ body: true, mutation: false },
);
command(
	["reports", "categories"],
	"GET",
	"/reports/categories",
	"List report categories.",
);
command(
	["reports", "filter-values"],
	"GET",
	"/reports/filter-values",
	"List values for a report filter.",
);

for (const [verb, method] of [
	["list", "GET"],
	["create", "POST"],
])
	command(
		["inbox", "inboxes", verb],
		method,
		"/inbox/inboxes",
		`${verb === "list" ? "List" : "Create"} inboxes.`,
		{
			body: method === "POST",
			pagination: method === "GET" ? "offset" : undefined,
		},
	);
for (const [verb, method] of [
	["get", "GET"],
	["update", "PATCH"],
	["delete", "DELETE"],
])
	command(
		["inbox", "inboxes", verb],
		method,
		"/inbox/inboxes/{id}",
		`${verb[0].toUpperCase()}${verb.slice(1)} an inbox.`,
		{ args: ["id"], body: method === "PATCH" },
	);
for (const [verb, method] of [
	["list", "GET"],
	["create", "POST"],
])
	command(
		["inbox", "conversations", verb],
		method,
		"/inbox/conversations",
		`${verb === "list" ? "List" : "Create"} conversations.`,
		{
			body: method === "POST",
			pagination: method === "GET" ? "offset" : undefined,
		},
	);
for (const [verb, method] of [
	["get", "GET"],
	["update", "PATCH"],
])
	command(
		["inbox", "conversations", verb],
		method,
		"/inbox/conversations/{id}",
		`${verb[0].toUpperCase()}${verb.slice(1)} a conversation.`,
		{ args: ["id"], body: method === "PATCH" },
	);
for (const action of ["assign", "snooze", "reply", "note"])
	command(
		["inbox", "conversations", action],
		"POST",
		`/inbox/conversations/{id}/${action === "note" ? "notes" : action}`,
		`${action[0].toUpperCase()}${action.slice(1)} on a conversation.`,
		{ args: ["id"], body: true },
	);
for (const action of ["close", "reopen"])
	command(
		["inbox", "conversations", action],
		"POST",
		`/inbox/conversations/{id}/${action}`,
		`${action[0].toUpperCase()}${action.slice(1)} a conversation.`,
		{ args: ["id"] },
	);
command(
	["inbox", "conversations", "messages"],
	"GET",
	"/inbox/conversations/{id}/messages",
	"List conversation messages.",
	{ args: ["id"], pagination: "cursor" },
);

const WHATSAPP_FLOW_DEFINITION_GOTCHAS = [
	"definition is the builder's JSON: { kind, entryScreen, screens, edges, bookingLinkId, ... }. Copy a definition from `inbox whatsapp-flows starters` instead of writing one from scratch.",
	"Unknown keys anywhere in definition fail with 422 and details.unknownKeys. Check the response's problems: it must be empty before sync.",
];
command(
	["inbox", "whatsapp-channels", "list"],
	"GET",
	"/inbox/whatsapp-channels",
	"List WhatsApp channels that Flows can belong to.",
	{ pagination: "offset", gotchas: ["Use a channel id as channelAccountId. readyForFlows false means the channel must be reconnected in Inbox before Flows can sync or send."] },
);
command(
	["inbox", "whatsapp-flows", "list"],
	"GET",
	"/inbox/whatsapp-flows",
	"List WhatsApp Flows.",
	{ pagination: "offset", gotchas: ["Filter with --query channelAccountId=ID or --query status=draft|published. Items are summaries; get a Flow for its definition and problems."] },
);
command(
	["inbox", "whatsapp-flows", "get"],
	"GET",
	"/inbox/whatsapp-flows/{id}",
	"Get a WhatsApp Flow with its definition and problems.",
	{ args: ["id"] },
);
command(
	["inbox", "whatsapp-flows", "create"],
	"POST",
	"/inbox/whatsapp-flows",
	"Create a draft WhatsApp Flow. Nothing is sent to Meta until sync.",
	{
		body: true,
		gotchas: [
			"Body: { channelAccountId, name, category, definition }. category is LEAD_GENERATION, APPOINTMENT_BOOKING, CUSTOMER_SUPPORT, SURVEY, SIGN_UP, or OTHER.",
			...WHATSAPP_FLOW_DEFINITION_GOTCHAS,
		],
	},
);
command(
	["inbox", "whatsapp-flows", "update"],
	"PATCH",
	"/inbox/whatsapp-flows/{id}",
	"Update a draft WhatsApp Flow.",
	{
		args: ["id"],
		body: true,
		gotchas: [
			"Body: { revision, name?, category?, definition? }. revision is required: send the value from your last get; 409 means someone saved in between, so get and apply the change again.",
			"definition replaces the whole definition. Published Flows return 409: duplicate them and edit the copy. The kind (form, appointment, order) can't change.",
			...WHATSAPP_FLOW_DEFINITION_GOTCHAS,
		],
	},
);
command(
	["inbox", "whatsapp-flows", "delete"],
	"DELETE",
	"/inbox/whatsapp-flows/{id}",
	"Delete a WhatsApp Flow here and at Meta.",
	{ args: ["id"], gotchas: ["Deletes the Meta draft, or deprecates a published Flow so customers can no longer open it. This can't be undone."] },
);
command(
	["inbox", "whatsapp-flows", "duplicate"],
	"POST",
	"/inbox/whatsapp-flows/{id}/duplicate",
	"Copy a WhatsApp Flow into a new editable draft.",
	{ args: ["id"], gotchas: ['The copy is named "<name> (copy)". Use it to change a published Flow.'] },
);
command(
	["inbox", "whatsapp-flows", "sync"],
	"POST",
	"/inbox/whatsapp-flows/{id}/sync",
	"Upload a WhatsApp Flow to Meta, optionally publishing it.",
	{
		args: ["id"],
		gotchas: [
			"Sends the Flow to Meta. Optional --data '{ \"publish\": true }' also publishes a clean upload, which locks the Flow for good.",
			"Read flow.metaValidationErrors and previewUrl in the response. Publish only when the user asked for it.",
		],
	},
);
command(
	["inbox", "whatsapp-flows", "send-test"],
	"POST",
	"/inbox/whatsapp-flows/{id}/send-test",
	"Send a WhatsApp Flow to a phone number as a test.",
	{
		args: ["id"],
		body: true,
		gotchas: [
			"Body: { to, body, cta }. to is a phone number with country code; cta is the button label (max 20 characters, no emoji).",
			"Sends a real WhatsApp message. Sync the Flow first; only send to a number the user gave you.",
		],
	},
);
command(
	["inbox", "whatsapp-flows", "flow-json"],
	"GET",
	"/inbox/whatsapp-flows/{id}/flow-json",
	"Show the Flow JSON that Workstation uploads to Meta.",
	{ args: ["id"], gotchas: ["Returns 422 with details.problems while the Flow has problems."] },
);
command(
	["inbox", "whatsapp-flows", "starters"],
	"GET",
	"/inbox/whatsapp-flows/starters",
	"List ready-made Flow definitions to start from.",
);
command(
	["inbox", "whatsapp-flows", "objects"],
	"GET",
	"/inbox/whatsapp-flows/objects",
	"List objects whose properties or records a Flow can use.",
);
command(
	["inbox", "whatsapp-flows", "properties"],
	"GET",
	"/inbox/whatsapp-flows/objects/{entityType}/properties",
	"List properties a Flow field can save answers to.",
	{ args: ["entityType"], gotchas: ["Each property has a ready field with propertyBinding. Copy it into a screen and give it your own id; keep its type, inputType, and options."] },
);

command(
	["chat", "users", "list"],
	"GET",
	"/chat/users",
	"List searchable workspace users available for direct chat.",
	{ pagination: "offset" },
);
command(
	["chat", "channels", "list"],
	"GET",
	"/chat/channels",
	"List visible chat channels.",
	{ pagination: "offset" },
);
command(
	["chat", "channels", "direct"],
	"POST",
	"/chat/channels/direct",
	"Find or create a direct chat channel with a workspace user.",
	{ body: true },
);
command(
	["chat", "members", "list"],
	"GET",
	"/chat/channels/{channelId}/members",
	"List members of a visible chat channel.",
	{ args: ["channelId"], pagination: "offset" },
);
command(
	["chat", "channels", "get"],
	"GET",
	"/chat/channels/{id}",
	"Get a chat channel.",
	{ args: ["id"] },
);
command(
	["chat", "messages", "list"],
	"GET",
	"/chat/channels/{channelId}/messages",
	"List channel messages.",
	{ args: ["channelId"], pagination: "cursor" },
);
const CHAT_BLOCKS_GOTCHAS = [
	"Body: { body?, bodyFormat?, blocks?, attachments? }; blocks accept any Slack Block Kit block (max 50).",
	"Block Kit problems never reject the message: inspect the response warnings array.",
	"Interactive controls (action_id) call back only to a Developer App with an interactivity URL; use url buttons for plain links.",
	"Block Kit reference: https://workstation.repzo.com/docs/developers/block-kit (append .md for Markdown).",
];
const CHAT_VIEWS_GOTCHAS = [
	"Requires a foxa-* Developer App token; delegated foxu-* user tokens get 403.",
	"Errors carry Slack's error name in error.details.slackError.",
	"View problems never reject the request: inspect the response warnings array.",
];
command(
	["chat", "send"],
	"POST",
	"/chat/channels/{channelId}/messages",
	"Send a channel message.",
	{
		args: ["channelId"],
		body: true,
		gotchas: [
			...CHAT_BLOCKS_GOTCHAS,
			"Reuse one clientMessageId UUID when retrying the same message.",
		],
	},
);
command(
	["chat", "messages", "update"],
	"PATCH",
	"/chat/messages/{id}",
	"Edit a chat message.",
	{ args: ["id"], body: true, gotchas: CHAT_BLOCKS_GOTCHAS },
);
command(
	["chat", "messages", "delete"],
	"DELETE",
	"/chat/messages/{id}",
	"Delete a chat message.",
	{ args: ["id"], gotchas: ["Returns 204 with no body."] },
);
command(
	["chat", "ephemeral", "send"],
	"POST",
	"/chat/channels/{channelId}/ephemeral",
	"Send an ephemeral message only one user sees (Slack chat.postEphemeral).",
	{
		args: ["channelId"],
		body: true,
		gotchas: [
			"Body: { userId, body?, blocks?, attachments?, parentMessageId? }; userId must be able to read the channel.",
			"Requires a foxa-* Developer App token; delegated foxu-* user tokens get 403.",
			"Not stored or listed: the returned id does not work with chat messages commands; controls work for 24 hours.",
			"Block Kit problems never reject the message: inspect the response warnings array.",
		],
	},
);
command(
	["chat", "views", "open"],
	"POST",
	"/chat/views/open",
	"Open a modal (Slack views.open).",
	{
		body: true,
		gotchas: [
			"Body: { trigger_id, view }; view.type is modal.",
			"trigger_id comes from a block_actions or view_submission payload the app received; it expires after 60 seconds and works once.",
			...CHAT_VIEWS_GOTCHAS,
		],
	},
);
command(
	["chat", "views", "push"],
	"POST",
	"/chat/views/push",
	"Push a view onto an open modal (Slack views.push).",
	{
		body: true,
		gotchas: [
			"Body: { trigger_id, view }; trigger_id comes from an interaction inside the open modal (60 seconds, single use).",
			"At most 3 views per modal stack: a fourth fails with 422 push_limit_reached.",
			...CHAT_VIEWS_GOTCHAS,
		],
	},
);
command(
	["chat", "views", "update"],
	"POST",
	"/chat/views/update",
	"Update an open view by view_id or external_id (Slack views.update).",
	{
		body: true,
		gotchas: [
			"Body: { view_id? | external_id?, hash?, view }; one of view_id or external_id is required.",
			"Pass the view's latest hash to avoid overwriting newer changes: a stale hash fails with 409 hash_conflict.",
			...CHAT_VIEWS_GOTCHAS,
		],
	},
);
command(
	["chat", "views", "publish"],
	"POST",
	"/chat/views/publish",
	"Publish a user's App Home tab (Slack views.publish).",
	{
		body: true,
		gotchas: [
			"Body: { user_id, view, hash? }; view.type is home and replaces that user's Home tab.",
			"A stale hash fails with 409 hash_conflict.",
			...CHAT_VIEWS_GOTCHAS,
		],
	},
);

for (const [verb, method] of [
	["list", "GET"],
	["place", "POST"],
])
	command(
		["voice", "calls", verb],
		method,
		"/voice/calls",
		`${verb === "list" ? "List" : "Place"} voice calls.`,
		{
			body: method === "POST",
			pagination: method === "GET" ? "offset" : undefined,
		},
	);
command(
	["voice", "calls", "get"],
	"GET",
	"/voice/calls/{id}",
	"Get a voice call.",
	{ args: ["id"] },
);
command(
	["voice", "channels"],
	"GET",
	"/voice/channels",
	"List voice channels.",
);
command(
	["voice", "analytics"],
	"GET",
	"/voice/analytics",
	"Get voice analytics.",
);
const VOICE_FLOW_LOGIN_GOTCHA = "Needs a browser login (repzo auth login) and the voice_calls.settings permission. API keys can't use call flows. If the scope is missing, log in again.";
const VOICE_FLOW_REVISION_GOTCHA = "Send the revision from your last read. A 409 means the flow changed since: read it again and redo the change, never guess.";
const voiceFlowCommand = (verb, method, path, description, options = {}) =>
	command(["voice", "flows", verb], method, path, description, {
		...options,
		gotchas: [...(options.gotchas ?? []), VOICE_FLOW_LOGIN_GOTCHA],
	});
voiceFlowCommand("list", "GET", "/voice/flows", "List call flows.", {
	pagination: "offset",
	gotchas: ["Filter with --query channelAccountId=ID from voice channels. Returns summaries; use voice flows get for the steps."],
});
voiceFlowCommand("get", "GET", "/voice/flows/{id}", "Get a call flow with its published graph and draft.", {
	args: ["id"],
	gotchas: ["Edit from draftGraph if it isn't null, otherwise graph. Keep the revision for the next write."],
});
voiceFlowCommand("create", "POST", "/voice/flows", "Create an inactive call flow. Changes no calls.", {
	body: true,
	gotchas: ["Body: { channelAccountId, name?, draftGraph? }. Without draftGraph it starts from the default flow. Step types, settings and branches are in the skill's call-flows reference. Unknown settings are refused."],
});
voiceFlowCommand("update", "PATCH", "/voice/flows/{id}", "Save a call flow's name or draft. Changes no calls.", {
	args: ["id"],
	body: true,
	gotchas: ["Body: { revision, name?, draftGraph? }. draftGraph replaces the whole draft. Saving a draft never goes live; run voice flows validate next.", VOICE_FLOW_REVISION_GOTCHA],
});
voiceFlowCommand("validate", "POST", "/voice/flows/{id}/validate", "Check a call flow without saving it.", {
	args: ["id"],
	mutation: false,
	gotchas: ["Checks the saved draft, or the published flow if there's no draft, or { draftGraph } if sent. issues block publishing; warnings don't. isLive true means publishing changes real calls straight away."],
});
voiceFlowCommand("publish", "POST", "/voice/flows/{id}/publish", "Publish a call flow's draft. On a live flow, real calls change straight away.", {
	args: ["id"],
	body: true,
	gotchas: ["Body: { revision }. Check isLive from voice flows validate first. If it's true, get the user's explicit go-ahead: real incoming calls change straight away.", VOICE_FLOW_REVISION_GOTCHA],
});
voiceFlowCommand("activate", "POST", "/voice/flows/{id}/activate", "Set a call flow live. Real calls on that number run it straight away.", {
	args: ["id"],
	body: true,
	gotchas: ["Body: { revision }. Replaces the line's current live flow, so get the user's explicit go-ahead and name the flow being replaced. Refused with unpublished changes, and for outbound flows.", VOICE_FLOW_REVISION_GOTCHA],
});
voiceFlowCommand("discard-draft", "POST", "/voice/flows/{id}/discard-draft", "Discard a call flow's unpublished changes.", {
	args: ["id"],
});
voiceFlowCommand("delete", "DELETE", "/voice/flows/{id}", "Delete a call flow.", {
	args: ["id"],
	gotchas: ["A live flow can't be deleted. Set another flow live first."],
});
voiceFlowCommand("workflows", "GET", "/voice/flow-workflows", "List workflows a call flow's Run workflow step can start.");

// Generated from the public Accounting API in repzo-crm (scripts/generate-cli-accounting-commands.ts).
const ACCOUNTING_GOTCHA = "Needs a browser login (repzo auth login) and Accounting access. Add --query entityId=ID to work in a legal entity other than your default.";
for (const item of ACCOUNTING_COMMANDS) {
	command(item.tokens, item.method, item.path, item.description, {
		...(item.args.length ? { args: item.args } : {}),
		...(item.body ? { body: true } : {}),
		...(item.pagination ? { pagination: item.pagination } : {}),
		...(item.download ? { download: true } : {}),
		mutation: item.mutation,
		gotchas: [...item.gotchas, ACCOUNTING_GOTCHA],
	});
}

// Workspace settings the books depend on (locations, tax rates, product
// categories, price lists, currencies, payment methods), generated from the
// public API in repzo-crm (scripts/generate-cli-accounting-commands.ts).
for (const item of SETTINGS_COMMANDS) {
	command(item.tokens, item.method, item.path, item.description, {
		...(item.args.length ? { args: item.args } : {}),
		...(item.body ? { body: true } : {}),
		...(item.pagination ? { pagination: item.pagination } : {}),
		mutation: item.mutation,
		...(item.gotchas.length ? { gotchas: item.gotchas } : {}),
	});
}

// Whole modules and extra actions on existing records (print templates,
// subscriptions, project tasks, ticket merges, …), generated from the public
// module resources in repzo-crm (server/api/v1/modules).
for (const item of MODULE_COMMANDS) {
	command(item.tokens, item.method, item.path, item.description, {
		...(item.args.length ? { args: item.args } : {}),
		...(item.body ? { body: true } : {}),
		...(item.pagination ? { pagination: item.pagination } : {}),
		...(item.download ? { download: true } : {}),
		mutation: item.mutation,
		...(item.gotchas.length ? { gotchas: item.gotchas } : {}),
	});
}

for (const [verb, method] of [
	["list", "GET"],
	["create", "POST"],
])
	command(
		["events", "subscriptions", verb],
		method,
		"/events/subscriptions",
		`${verb === "list" ? "List" : "Create"} event subscriptions.`,
		{
			body: method === "POST",
			pagination: method === "GET" ? "offset" : undefined,
		},
	);
for (const [verb, method] of [
	["get", "GET"],
	["update", "PATCH"],
	["delete", "DELETE"],
])
	command(
		["events", "subscriptions", verb],
		method,
		"/events/subscriptions/{id}",
		`${verb[0].toUpperCase()}${verb.slice(1)} an event subscription.`,
		{ args: ["id"], body: method === "PATCH" },
	);
command(
	["send", "campaigns", "list"],
	"GET",
	"/send/campaigns",
	"List Send campaigns.",
	{ pagination: "offset" },
);
command(
	["send", "campaigns", "get"],
	"GET",
	"/send/campaigns/{id}",
	"Get a Send campaign with its content, audience, trigger, goal, and stats.",
	{
		args: ["id"],
		gotchas: ["Returns payload, audience, triggerConfig, goal, brandId, approvalRequired, rejectionReason, and stats (sent, delivered, failed, bounced, openedUnique, clickedUnique, replied, complained, suppressed, unsubscribed, goalHits); stats refresh every few minutes."],
	},
);
const SEND_CAMPAIGN_BODY_GOTCHAS = [
	"Body: { name, sendCategory: marketing|sales|transactional|system, deliveryChannel: email|whatsapp, contentType?, payload?, emailTemplateId?, segmentId?, audienceFilters?, excludeSegmentIds?, subscriptionTypeId?, brandId?, channelAccountId?, mode?: fixed|continuous, triggerType?: manual|schedule|event, triggerConfig?, scheduleStart?, scheduleEnd?, timezone?, goal?: { event, label?, ttlDays: 1|3|7|30 }, frequencyConfig?, description? }. Creates a draft.",
	"Email payload: { subject, preheader?, bodyHtml, designJson? (Unlayer design as a JSON string) }. {{contact.firstName}} and, for event-started sends, {{event.<property>}} fill per recipient.",
	"emailTemplateId copies subject, bodyHtml, and designJson from a saved template (repzo email-templates list); keys you also put in payload win.",
	"Marketing and sales need segmentId (repzo segments list) or audienceFilters (segment rule format; check the count with repzo send audience estimate). Transactional and system sends have no audience.",
	"Event-started send: mode \"continuous\" + triggerType \"event\" + triggerConfig { eventName, filters?: [{ property, operator, value }] } (names from repzo send event-types list). event with mode fixed returns 422.",
	"Ids: brandId from repzo send brands list (unset = workspace default sender), subscriptionTypeId from repzo send subscription-types list, channelAccountId (WhatsApp number) from repzo inbox whatsapp-channels list.",
];
command(["send", "campaigns", "create"], "POST", "/send/campaigns", "Create a draft Send campaign (email or WhatsApp).", {
	body: true,
	gotchas: SEND_CAMPAIGN_BODY_GOTCHAS,
});
command(["send", "campaigns", "update"], "PATCH", "/send/campaigns/{id}", "Edit a Send campaign.", {
	args: ["id"],
	body: true,
	gotchas: [
		"Body: any create field except sendCategory and deliveryChannel, which can't change. mode is locked after launch; launched campaigns accept only what the app allows.",
		"payload replaces the whole payload: get the campaign first and send every payload key you want to keep.",
	],
});
command(["send", "campaigns", "delete"], "DELETE", "/send/campaigns/{id}", "Delete a Send campaign that never sent.", {
	args: ["id"],
	gotchas: ["Only campaigns that never sent anything can be deleted; archive launched ones with send campaigns archive."],
});
const SEND_CAMPAIGN_ACTIONS = {
	launch: ["Launch a draft Send campaign.", [
		"Run send campaigns test and send campaigns skip-preview first. 422 explains what is missing before it can launch; fix it with send campaigns update.",
		"Returns the campaign; status pending_approval means an approver must run send campaigns approve before it goes out.",
	]],
	pause: ["Pause a live Send campaign.", []],
	resume: ["Resume a paused Send campaign.", []],
	complete: ["Mark a Send campaign complete so it stops sending.", []],
	archive: ["Archive a Send campaign.", ["Use this for campaigns that already sent; delete only works for ones that never sent."]],
};
for (const [action, [description, gotchas]] of Object.entries(SEND_CAMPAIGN_ACTIONS))
	command(["send", "campaigns", action], "POST", `/send/campaigns/{id}/${action}`, description, {
		args: ["id"],
		gotchas: ["No body. Returns the campaign with its new status.", ...gotchas],
	});
command(["send", "campaigns", "approve"], "POST", "/send/campaigns/{id}/approve", "Approve a Send campaign waiting for approval.", {
	args: ["id"],
	gotchas: ['Optional --data \'{ "notes": "…" }\'. Only for status pending_approval.'],
});
command(["send", "campaigns", "reject"], "POST", "/send/campaigns/{id}/reject", "Reject a Send campaign waiting for approval.", {
	args: ["id"],
	body: true,
	gotchas: ["Body: { reason } (required). The reason shows on the campaign as rejectionReason."],
});
command(["send", "campaigns", "clone"], "POST", "/send/campaigns/{id}/clone", "Copy a Send campaign into a new draft.", {
	args: ["id"],
	gotchas: ['Optional --data \'{ "name": "New name" }\'. The copy defaults to "<name> (Copy)" and returns 201 with the new draft.'],
});
command(["send", "campaigns", "test"], "POST", "/send/campaigns/{id}/test", "Send a test of a Send campaign to one address or contact.", {
	args: ["id"],
	body: true,
	gotchas: [
		"Body: { identifier } (email or phone) or { contactId } to fill tokens with that contact. One is required.",
		"Sends a real message whose subject starts with [TEST]. Skips frequency caps and subscriptions; suppressions still apply. Only send to an address the user gave you.",
	],
});
command(["send", "campaigns", "deliveries"], "GET", "/send/campaigns/{id}/deliveries", "List a Send campaign's deliveries, one per recipient.", {
	args: ["id"],
	pagination: "offset",
	gotchas: ["Filter with --query status=pending|sending|sent|delivered|failed|bounced|dismissed|suppressed|unsubscribed|deferred, contactId=UUID, engagement=opened|not_opened|clicked|not_clicked."],
});
command(["send", "campaigns", "skip-preview"], "GET", "/send/campaigns/{id}/skip-preview", "Preview how many recipients a Send campaign would skip, and why.", {
	args: ["id"],
	gotchas: ["Counts opt-outs, suppressions, frequency caps, and exclusions. Run it before launch."],
});
command(["send", "audience", "estimate"], "POST", "/send/audience/estimate", "Count contacts matching audience rules right now.", {
	body: true,
	mutation: false,
	gotchas: ["Body: { audienceFilters } in segment rule format. Returns { total } before opt-outs, suppressions, and caps. Read-only: needs send:read and no --yes."],
});
command(["send", "brands", "list"], "GET", "/send/brands", "List sender addresses to use as a campaign brandId.", {
	pagination: "offset",
	gotchas: ["Each brand has fromName, fromEmail, replyToEmail, isDefault, emailVerified, and domainAuthenticated. Campaigns without brandId use the isDefault brand."],
});
command(["send", "subscription-types", "list"], "GET", "/send/subscription-types", "List subscription types to use as a campaign subscriptionTypeId.", {
	pagination: "offset",
});
// One-off sends go through POST /send/dispatch; the command fixes sendCategory
// (marketing/sales must go through a campaign).
command(
	["send", "transactional"],
	"POST",
	"/send/dispatch",
	"Send a transactional message.",
	{
		body: true,
		bodyFields: { sendCategory: "transactional" },
		gotchas: ["Sends through POST /send/dispatch with sendCategory \"transactional\" set for you. Body: { contactId | identifier, deliveryChannel, templateId? | payload?, idempotencyKey?, … }."],
	},
);
command(["send", "system"], "POST", "/send/dispatch", "Send a system message.", {
	body: true,
	bodyFields: { sendCategory: "system" },
	gotchas: ["Sends through POST /send/dispatch with sendCategory \"system\" set for you."],
});
const SEND_EVENT_RECORD_GOTCHAS = [
	"Body: { name, <identifier>, properties?, occurredAt?, dedupeKey?, context? }. Needs tracking:write (older send:write keys still work).",
	"The event type's primaryObject decides the identifier, tried in this order: contact → contactId, identityId, match, email, phone; account → accountId, match, domain; deal → dealId, match; ticket → ticketId, ticketNumber, match.",
	"match: { property, value } finds the record by a property whose value is unique (a native name such as externalId, or custom_<definitionId>). None → 422 no_match; several → 422 ambiguous_match.",
	"createContact: true (contact events only) creates a contact from email or phone when none matches. The contact block (firstName, lastName, phone, company, title, source, utm*, gclid, fbclid) fills only that new contact, never an existing one.",
	"Pass a stable dedupeKey: a repeat with the same name and dedupeKey returns 200 with duplicate: true and records nothing. Recorded events can't be edited or deleted.",
	"Rejections return 422 { error: { code, message } } (invalid_payload, invalid_name, archived_event, no_match, ambiguous_match, invalid_property, limit_exceeded); 429 monthly_limit. Requests are limited to 120/min per credential, so use send events batch for many events.",
];
command(["send", "event"], "POST", "/send/events", "Record one event (something a contact, account, deal, or ticket did).", {
	body: true,
	gotchas: SEND_EVENT_RECORD_GOTCHAS,
});
command(["send", "events", "record"], "POST", "/send/events", "Record one event (something a contact, account, deal, or ticket did).", {
	body: true,
	hidden: true,
	aliasOf: ["send", "event"],
});
command(["send", "events", "batch"], "POST", "/send/events/batch", "Record up to 500 events in one request; inspect per-event results.", {
	body: true,
	gotchas: [
		"Body: { events: [1–500 bodies shaped like send event] }. Each event is checked and recorded on its own, in order; one bad event never blocks the rest.",
		"HTTP 200 can include rejections: inspect recorded, duplicates, rejected, and results[] ({ index, status: recorded|duplicate|rejected, id?, code?, message? }). Fix and resend only the rejected items.",
		"Give every event a dedupeKey so resending a whole batch after a failure records nothing twice. 400 means the batch itself is invalid (events missing, empty, or over 500).",
		"Once the workspace's monthly event limit is reached, the remaining events are rejected with monthly_limit.",
	],
});
command(["send", "events", "list"], "GET", "/send/events", "List recorded events, newest first.", {
	pagination: "offset",
	gotchas: [
		"Needs tracking:read. Filter with --query name=EVENT_NAME, contactId, accountId, dealId, ticketId, identityId, objectType=contact|account|deal|ticket|none, source=api|widget|internal|import, occurredAfter=ISO, occurredBefore=ISO (inclusive).",
		"Unknown query parameters (including --q) return 422 validation_error.",
	],
});
command(["send", "events", "get"], "GET", "/send/events/{id}", "Get one recorded event with its properties and auto-filled context.", {
	args: ["id"],
});
command(["send", "event-types", "list"], "GET", "/send/event-types", "List the event type catalog: defined and learned event names.", {
	pagination: "offset",
	gotchas: [
		"Filter with --query q=TEXT (name or label), status=active|archived, origin=manual|auto, primaryObject=contact|account|deal|ticket|none.",
		"origin manual = defined in Workstation or the API, so occurrences' properties are checked strictly; origin auto = learned from incoming events.",
	],
});
command(["send", "event-types", "get"], "GET", "/send/event-types/{name}", "Get one event type with its primary record and properties.", {
	args: ["name"],
});
command(["send", "event-types", "create"], "POST", "/send/event-types", "Define an event type, the record it is about, and its properties.", {
	body: true,
	gotchas: [
		"Body: { name, label?, description?, primaryObject?: contact|account|deal|ticket|none (default contact), captureContext? (default true), properties?: [{ name, type, label?, description?, options? }] }.",
		"Property types: text, long_text, number, currency, boolean, date, datetime, select, multi_select (with options), url, email, phone, country.",
		"Defined types are strict: an occurrence with a property that isn't defined or doesn't fit its type is rejected with invalid_property. 409 if the name exists; up to 500 types per workspace.",
	],
});
command(["send", "event-types", "update"], "PATCH", "/send/event-types/{name}", "Change, archive, or restore an event type.", {
	args: ["name"],
	body: true,
	gotchas: [
		"Body: any of label, description, primaryObject, captureContext, properties (replaces the whole list), archived. The name can't be changed: campaigns, segments, and goals refer to it.",
		"archived: true rejects new occurrences with archived_event; archived: false restores the type.",
		"Editing a learned (origin auto) type makes it manual, so its properties are then checked strictly. Get the type first and send the full properties list.",
	],
});
command(
	["send", "opt-out"],
	"POST",
	"/send/subscriptions/opt-out",
	"Opt a contact out of a subscription type.",
	{ body: true },
);

const AI_VISIBILITY_RANGE_GOTCHA = "Filter with --query from=YYYY-MM-DD, to=YYYY-MM-DD (default: last 30 days), engine=chatgpt|gemini|perplexity|claude|google_ai, locale=en|ar, groupId=ID.";
const AI_VISIBILITY_CHARGE_GOTCHA = "Charges the AI balance and counts against a daily limit (429 when spent).";
command(["ai-visibility", "overview"], "GET", "/ai-visibility/overview", "Get the AI Visibility Overview tab: visibility, sentiment, share of voice, brands, and trends.", {
	gotchas: [AI_VISIBILITY_RANGE_GOTCHA, "Calculated from tracked answers, so it can't be edited. Change what's tracked with ai-visibility settings update, competitors, and prompts."],
});
command(["ai-visibility", "citations"], "GET", "/ai-visibility/citations", "Get the AI Visibility Citations tab: which sites and pages AI assistants cite.", {
	gotchas: [AI_VISIBILITY_RANGE_GOTCHA, "Calculated from tracked answers, so it can't be edited. Add a source you own to additionalDomains with ai-visibility settings update so future citations count as yours."],
});
command(["ai-visibility", "referrals"], "GET", "/ai-visibility/referrals", "Get the visitors, contacts, and deals AI assistants sent.", {
	gotchas: ["Filter with --query from=YYYY-MM-DD and to=YYYY-MM-DD. Contacts and deals are limited to what you can see."],
});
command(["ai-visibility", "settings", "get"], "GET", "/ai-visibility/settings", "Get the tracked brand, competitors, prompt groups, and available options.", {
	gotchas: ["settings is null until the brand is saved. options lists engines, locales, countries, the price per answer, and the active prompt limit."],
});
command(["ai-visibility", "settings", "update"], "PATCH", "/ai-visibility/settings", "Set up or change the tracked brand and tracking.", {
	body: true,
	gotchas: [
		"Body: { brandName, brandAliases?, domain, additionalDomains?, description?, businessType?: b2b|b2c|both, country, engines: [chatgpt|gemini|perplexity|claude|google_ai], locales: [en|ar], trackingEnabled?, monthlyBudgetUsd?, completeSetup? }. The first save needs brandName, domain, country, engines, and locales; after that, fields you omit stay as they are.",
		"Setup order: save the brand, add prompts, then send { \"completeSetup\": true }. That starts daily tracking, and every answer charges the AI balance (402 when empty).",
		"Pause with { \"trackingEnabled\": false }; history stays. monthlyBudgetUsd: null removes the limit.",
	],
});
for (const [resource, description] of [
	["competitors", "competitor"],
	["groups", "prompt group"],
]) {
	const path = `/ai-visibility/${resource}`;
	const bodyGotchas = resource === "competitors"
		? ["Body: { name, aliases?, domain? }. Up to 15. Add local spellings as aliases; changes only affect future answers."]
		: ["Body: { name }. Names are unique. Use the ID as groupId on prompts."];
	command(["ai-visibility", resource, "list"], "GET", path, `List ${description}s.`);
	command(["ai-visibility", resource, "create"], "POST", path, `Add a ${description}.`, { body: true, gotchas: bodyGotchas });
	command(["ai-visibility", resource, "update"], "PATCH", `${path}/{id}`, `Change a ${description}.`, {
		args: ["id"],
		body: true,
		gotchas: resource === "competitors" ? [...bodyGotchas, "Fields you omit stay as they are; domain: null clears it."] : bodyGotchas,
	});
	command(["ai-visibility", resource, "delete"], "DELETE", `${path}/{id}`, `Remove a ${description}.`, { args: ["id"] });
}
command(["ai-visibility", "prompts", "list"], "GET", "/ai-visibility/prompts", "List tracked prompts with their results for a date range.", {
	pagination: "offset",
	gotchas: [`${AI_VISIBILITY_RANGE_GOTCHA} Also q=TEXT and active=true|false.`, "summary covers every matching prompt, not just this page."],
});
command(["ai-visibility", "prompts", "get"], "GET", "/ai-visibility/prompts/{id}", "Get a prompt with its trend, brand ranking, and latest full answers.", {
	args: ["id"],
	gotchas: ["Filter with --query from=YYYY-MM-DD and to=YYYY-MM-DD."],
});
command(["ai-visibility", "prompts", "create"], "POST", "/ai-visibility/prompts", "Add up to 100 prompts to track.", {
	body: true,
	gotchas: [
		"Body: { prompts: [{ text, locale: en|ar, groupId?, stage?: awareness|consideration|evaluation|decision, active?, source?, translationOfId? }] }. Save the brand first (409 otherwise).",
		"A prompt already tracked in that language is skipped and counted in skipped. Once tracking is on, each active prompt is asked of every engine daily, which charges the AI balance.",
	],
});
command(["ai-visibility", "prompts", "update"], "PATCH", "/ai-visibility/prompts/{id}", "Edit, regroup, pause, or resume a prompt.", {
	args: ["id"],
	body: true,
	gotchas: ["Body: any of { text, locale, groupId, stage, active }. active: false pauses; null clears groupId or stage. New wording applies from the next run; past answers stay."],
});
command(["ai-visibility", "prompts", "delete"], "DELETE", "/ai-visibility/prompts/{id}", "Delete a prompt. Its past answers stay in reports.", { args: ["id"] });
command(["ai-visibility", "prompts", "suggest"], "POST", "/ai-visibility/prompts/suggest", "Suggest prompts with AI from your CRM and inbox questions.", {
	body: true,
	gotchas: ["Body: { locale: en|ar, count?: 3-25, useInbox? }.", "Saves nothing: add the ones the user picks with ai-visibility prompts create, keeping each suggestion's source and stage.", AI_VISIBILITY_CHARGE_GOTCHA],
});
command(["ai-visibility", "prompts", "translate"], "POST", "/ai-visibility/prompts/translate", "Add the other-language version of prompts with AI.", {
	body: true,
	gotchas: ["Body: { promptIds: [1-25 IDs], to: en|ar }. Creates linked prompts.", AI_VISIBILITY_CHARGE_GOTCHA],
});
command(["ai-visibility", "prompts", "run"], "POST", "/ai-visibility/prompts/run", "Check prompts now instead of waiting for the daily run.", {
	body: true,
	gotchas: ["Body: { promptIds: [1-25 IDs] }. Needs setup finished. Only asks prompts without today's answers; results arrive within minutes, so read them later.", "Charges the AI balance. Limited to 30 a day per workspace (429 when spent)."],
});
command(["ai-visibility", "recommendations", "list"], "GET", "/ai-visibility/recommendations", "List recommendations with linked prompts and measured impact.", {
	gotchas: ["Filter with --query status=open|in_progress|done|dismissed|active (active = open or in progress). Up to 100, highest priority first."],
});
command(["ai-visibility", "recommendations", "get"], "GET", "/ai-visibility/recommendations/{id}", "Get a recommendation with its draft.", { args: ["id"] });
command(["ai-visibility", "recommendations", "update"], "PATCH", "/ai-visibility/recommendations/{id}", "Edit a recommendation's wording, draft, status, or assignee.", {
	args: ["id"],
	body: true,
	gotchas: [
		"Body: any of { status: open|in_progress|done|dismissed, assigneeUserId, title, description, rationale, priority: high|medium|low, targetUrl, draftTitle, draftMarkdown }. null clears assigneeUserId, rationale, targetUrl, draftTitle, or draftMarkdown.",
		"Editing an open recommendation moves it to in_progress so the weekly refresh keeps it. Drafts are only for types create_content and update_page.",
		"status done records today's visibility as the baseline for measuring impact, so only set it when the work is really done.",
	],
});
command(["ai-visibility", "recommendations", "bulk-update"], "POST", "/ai-visibility/recommendations/bulk-update", "Change status or assignee on up to 100 recommendations.", {
	body: true,
	gotchas: ["Body: { ids: [1-100 IDs], status?, assigneeUserId? }. Wording can only be edited one at a time."],
});
command(["ai-visibility", "recommendations", "generate"], "POST", "/ai-visibility/recommendations/generate", "Generate recommendations from the last four weeks of tracking.", {
	gotchas: ["No body. Replaces open recommendations nobody touched; anything edited, assigned, in progress, done, dismissed, or with a draft stays. 409 until there's tracking data.", AI_VISIBILITY_CHARGE_GOTCHA],
});
command(["ai-visibility", "recommendations", "draft"], "POST", "/ai-visibility/recommendations/{id}/draft", "Write a page draft for a content recommendation with AI.", {
	args: ["id"],
	gotchas: ["No body. Replaces any existing draft, including hand edits: read draftMarkdown first. Only for types create_content and update_page.", "Charges the AI balance."],
});
command(["ai-visibility", "recommendations", "save-draft"], "POST", "/ai-visibility/recommendations/{id}/content-hub", "Save a recommendation's draft as a Content Hub article.", {
	args: ["id"],
	body: true,
	gotchas: ["Body: { collectionId } from repzo collections list. The article stays a draft in Content Hub. Needs the Content Hub module and permission to create content."],
});
command(["ai-visibility", "recommendations", "create-task"], "POST", "/ai-visibility/recommendations/{id}/task", "Turn a recommendation into a task due in a week.", {
	args: ["id"],
	gotchas: ['Optional --data \'{ "ownerUserId": "ID" }\'. Defaults to the assignee, then you. Needs permission to create activities.'],
});
command(["ai-visibility", "audits", "list"], "GET", "/ai-visibility/audits", "List the latest 50 page checks with how often each page was cited.");
command(["ai-visibility", "audits", "run"], "POST", "/ai-visibility/audits", "Check a page's AI readiness.", {
	body: true,
	gotchas: ["Body: { url }. Only pages on your own or a tracked competitor's site. A page that can't be loaded returns a check with status failed."],
});

const DRIVE_VIEW_GOTCHA = "Returns { folders, files, meta: { limit, truncated } }, up to 200 of each.";
command(["drive", "recent"], "GET", "/drive/recent", "List your recently changed Drive files.", {
	gotchas: ["--query limit=1-200, default 50. Only files you own."],
});
command(["drive", "starred"], "GET", "/drive/starred", "List the Drive files and folders you starred.", { gotchas: [DRIVE_VIEW_GOTCHA] });
command(["drive", "shared"], "GET", "/drive/shared", "List Drive files and folders shared with you.", {
	gotchas: [DRIVE_VIEW_GOTCHA, "Includes folders shared with your department or the whole workspace."],
});
command(["drive", "trash"], "GET", "/drive/trash", "List your Drive Trash.", {
	gotchas: [DRIVE_VIEW_GOTCHA, "Trash empties itself after 30 days."],
});
command(["drive", "search"], "GET", "/drive/search", "Search your Drive files and folders by name.", {
	gotchas: ["Pass --query q=TEXT. Only covers what you own: up to 20 folders and 40 files. Browse what others shared with drive shared."],
});
command(["drive", "unshare"], "DELETE", "/drive/shares/{id}", "Stop sharing a Drive file or folder.", {
	args: ["id"],
	gotchas: ["The share ID comes from drive folders shares or drive files shares. Only the owner can remove it."],
});
const DRIVE_SHARE_GOTCHAS = (permission) => [
	`Body: exactly one of { sharedWithUserId } (repzo metadata users), { sharedWithDepartmentId } (repzo metadata departments), or { sharedWithEmail }${permission}. Only the owner can share.`,
	"sharedWithEmail emails that person a link that opens it without an account, which sends real email outside the workspace: confirm the address with the user first. Each call sends a new invite.",
];
for (const [resource, label, bodyGotchas] of [
	["folders", "folder", ["Body: any of { name, parentId, color, icon, visibility: private|shared|org }. parentId moves it (null = top level). null clears color or icon.", "visibility org lets everyone in the workspace view it and everything inside: confirm with the user first. Only the owner can change a folder."]],
	["files", "file", ["Body: any of { name, parentId }. parentId moves it (null = top level). Only the owner can change a file."]],
]) {
	const path = `/drive/${resource}`;
	command(["drive", resource, "list"], "GET", path, `List Drive ${label}s in a folder, or your own at the top level.`, {
		pagination: "offset",
		gotchas: ["--query parentId=FOLDER_ID lists a folder you can see, including what others added. Without it, your own top-level items."],
	});
	command(["drive", resource, "get"], "GET", `${path}/{id}`, `Get a Drive ${label}.`, {
		args: ["id"],
		...(resource === "folders" ? { gotchas: ["Includes path, from the top level down to this folder."] } : {}),
	});
	command(["drive", resource, "update"], "PATCH", `${path}/{id}`, `Rename or move a Drive ${label}.`, { args: ["id"], body: true, gotchas: bodyGotchas });
	command(["drive", resource, "trash"], "POST", `${path}/{id}/trash`, `Move a Drive ${label} to Trash.`, {
		args: ["id"],
		gotchas: ["No body. Undo with restore. Only the owner can."],
	});
	command(["drive", resource, "restore"], "POST", `${path}/{id}/restore`, `Restore a Drive ${label} from Trash.`, { args: ["id"] });
	command(["drive", resource, "delete"], "DELETE", `${path}/{id}`, `Delete a Drive ${label} forever.`, {
		args: ["id"],
		gotchas: ["It must be in Trash first (409 otherwise). This can't be undone: use trash unless the user asked to delete it forever."],
	});
	command(["drive", resource, "star"], "PUT", `${path}/{id}/star`, `Star a Drive ${label}.`, { args: ["id"], gotchas: ["Safe to repeat."] });
	command(["drive", resource, "unstar"], "DELETE", `${path}/{id}/star`, `Remove a Drive ${label}'s star.`, { args: ["id"], gotchas: ["Safe to repeat."] });
	command(["drive", resource, "shares"], "GET", `${path}/{id}/shares`, `List who a Drive ${label} is shared with.`, {
		args: ["id"],
		gotchas: ["Only the owner can."],
	});
	command(["drive", resource, "share"], "POST", `${path}/{id}/shares`, `Share a Drive ${label}.`, {
		args: ["id"],
		body: true,
		gotchas: DRIVE_SHARE_GOTCHAS(resource === "folders" ? ", plus permission?: view|edit (edit lets them manage its contents). Sharing again with the same person or department changes their access" : "; files are always view-only"),
	});
}
command(["drive", "folders", "create"], "POST", "/drive/folders", "Create a Drive folder.", {
	body: true,
	gotchas: ["Body: { name, parentId?, color?, icon?, visibility?: private|shared|org }. Default visibility is private. Inside someone else's folder you need edit access."],
});
command(["drive", "files", "upload"], "POST", "/drive/files", "Upload a file to Drive.", {
	args: ["file"],
	file: true,
	directUpload: "/drive/files/direct-uploads",
	gotchas: ["--query parentId=FOLDER_ID picks the folder; without it the file goes to the top level of your Drive.", "Files over 25 MB go straight to storage automatically. Any file type is allowed."],
});
command(["drive", "files", "download"], "GET", "/drive/files/{id}/content", "Download a Drive file to disk.", {
	args: ["id"],
	download: true,
	gotchas: ["--output PATH sets where it goes (a folder keeps the file's name); default is the file's name in the current folder. Refuses to overwrite unless you add --force.", "Files in Trash can't be downloaded; restore them first."],
});

command(
	["associations", "list"],
	"GET",
	"/associations",
	"List associations for an activity or email.",
);
command(
	["associations", "by-entity"],
	"GET",
	"/associations/by-entity",
	"List records associated with a CRM entity.",
);
command(
	["associations", "replace"],
	"POST",
	"/associations",
	"Replace all associations for an activity or email.",
	{ body: true },
);
command(
	["tags", "entity", "list"],
	"GET",
	"/tags/entities/{entityType}/{entityId}",
	"List tags on an entity.",
	{ args: ["entityType", "entityId"] },
);
command(
	["tags", "entity", "replace"],
	"PUT",
	"/tags/entities/{entityType}/{entityId}",
	"Replace tags on an entity.",
	{ args: ["entityType", "entityId"], body: true },
);
command(
	["email-templates", "clone"],
	"POST",
	"/email-templates/{id}/clone",
	"Copy an email template's subject, HTML, and design into a new template.",
	{ args: ["id"], gotchas: ['Optional --data \'{ "name": "New name" }\'. The copy defaults to "<name> (Copy)".'] },
);
command(
	["segments", "evaluate"],
	"POST",
	"/segments/{id}/evaluate",
	"Evaluate a segment and refresh its count.",
	{ args: ["id"] },
);
command(
	["forms", "publish"],
	"POST",
	"/forms/{id}/publish",
	"Publish a form.",
	{ args: ["id"] },
);
command(
	["forms", "archive"],
	"POST",
	"/forms/{id}/archive",
	"Archive a form.",
	{ args: ["id"] },
);
for (const action of ["submit", "approve"])
	command(
		["requests", action],
		"POST",
		`/requests/{id}/${action}`,
		`${action[0].toUpperCase()}${action.slice(1)} a request.`,
		{ args: ["id"] },
	);
command(
	["requests", "reject"],
	"POST",
	"/requests/{id}/reject",
	"Reject a request with a reason.",
	{ args: ["id"], body: true },
);
for (const action of ["publish", "unpublish", "archive"])
	command(
		["articles", action],
		"POST",
		`/content/articles/{id}/${action}`,
		`${action[0].toUpperCase()}${action.slice(1)} an article.`,
		{ args: ["id"] },
	);
const AGENT_ETAG_GOTCHA = "Read the agent first and pass its meta.etag as --if-match; a 412 means it changed meanwhile: re-read, rebase, preview again.";
const AGENT_PLAYBOOK_TOOL_GOTCHA = "Playbook [[tool]] steps and procedure tool steps may only name tools that agents tools lists with allowed: true.";
command(["agents", "list"], "GET", "/agents", "List AI agents.", { pagination: "offset" });
command(["agents", "templates"], "GET", "/agents/templates", "List the starter templates agents create can start from.", {
	gotchas: ["Keys: service, support, sales, appointment, commerce, order_status, reactivation, reminder. Each lists the functions it enables and the setup steps it still needs."],
});
command(["agents", "get"], "GET", "/agents/{id}", "Get a curated AI agent configuration.", {
	args: ["id"],
	gotchas: ["Returns meta.etag; send it as --if-match on agents update. Includes channelMode, handoffSettings, and chatSettings (null for calling-only agents)."],
});
command(["agents", "create"], "POST", "/agents", "Create a draft chat AI agent, optionally from a template.", {
	body: true,
	gotchas: [
		"Body: { name (required, ≤255), description?, templateKey?, playbook?, role?, tone?, languageBehavior?, fallbackBehavior?, visibilityScope?: org|department|private, handoffSettings? }.",
		"Always creates a chat agent in draft status. Calling (voice) agents still need the web app to pick a model and voice.",
		"Read agents templates for templateKey values.",
	],
});
command(["agents", "update"], "PATCH", "/agents/{id}", "Update an AI agent draft, settings, or Playbook.", {
	args: ["id"],
	body: true,
	gotchas: [
		AGENT_ETAG_GOTCHA,
		"Updatable: name, description, playbook, role, tone, languageBehavior, fallbackBehavior, visibilityScope, status (incl. archived), handoffSettings (object, or null for defaults), chatSettings ({ endChatEnabled?, autoCloseMinutes? }, merged).",
		"handoffSettings: { conditions: ≤10 strings ≤300 chars, messageMode: ai|fixed (fixed needs messageText), routeTo: inbox|user|department, routeUserId, routeDepartmentId, afterHandoff: stop|keep_helping, summaryNote }.",
		"Run agents playbook validate with the new Playbook first; flows compile on save and an invalid Playbook returns 422 without saving.",
		AGENT_PLAYBOOK_TOOL_GOTCHA,
	],
});
command(["agents", "delete"], "DELETE", "/agents/{id}", "Soft-delete an AI agent.", {
	args: ["id"],
	gotchas: ["Needs ai_agents.delete. System agents return 403. Prefer status archived via agents update when the user only wants it out of the way."],
});
command(["agents", "functions", "list"], "GET", "/agents/{id}/functions", "List the agent's configurable Functions (CRM actions) and whether each is enabled.", {
	args: ["id"],
	pagination: "offset",
	gotchas: [
		"This is the authoritative Function catalog; newer servers may add functions. Default limit is 50.",
		"Each item has enabled, channels (chat/calling), helpers (read tools enabled with it), config, and usedIn (Playbook flows and procedures that depend on it).",
	],
});
command(["agents", "functions", "get"], "GET", "/agents/{id}/functions/{name}", "Get one Function with its bindable input fields.", {
	args: ["id", "name"],
	gotchas: ["fields[] lists the bindable input keys (with type, required, options, referenceEntity) to use in config.bindings."],
});
command(["agents", "functions", "update"], "PATCH", "/agents/{id}/functions/{name}", "Enable, disable, or configure one agent Function.", {
	args: ["id", "name"],
	body: true,
	gotchas: [
		"Body: { enabled: boolean, config?: { instructions? (≤2000 chars), bindings?, whatsappFlows?, googleSheets? } }.",
		"bindings: { FIELD_KEY: { source: \"agent\", instructions? } | { source: \"fixed\", value } | { source: \"variable\", variable } }. Get field keys from agents functions get.",
		"upsert_contact can move the chat's contact to a contact-pipeline stage (stageId, plus pipelineId for another contact pipeline) and set its owner (ownerUserId, an active member). Take both IDs from the field options of agents functions get. It never moves a contact back to an earlier stage of the same pipeline (the result says skipped) unless the stageId binding adds allowBackward: true; allowBackward is rejected on any other field.",
		"send_whatsapp_flow needs config.whatsappFlows: [{ flowId, instructions? }] with 1–20 published Flows from agents whatsapp-flows; it is chat (WhatsApp) only.",
		"lookup_google_sheet_rows, add_google_sheet_row and update_google_sheet_row need config.googleSheets: [{ spreadsheetId, tab?, instructions? }] with 1–10 sheets from agents google-sheets. Google Sheets must be connected and the sheets picked in the web app first (Marketplace → Google Sheets).",
		"Disabling a function still used by a Playbook flow or procedure returns 409: edit the Playbook or procedure first (see usedIn).",
		"Changes the draft; publish to make it live.",
	],
});
command(["agents", "tools"], "GET", "/agents/{id}/tools", "List every tool name the agent can use in Playbook [[tool]] steps and procedures.", {
	args: ["id"],
	pagination: "offset",
	gotchas: [
		"Use only names with allowed: true. A function's tool becomes allowed after agents functions update enables it.",
		"kind: core (always on), function, helper, external (connector tools, named mcp_*). Default limit is 100.",
		"Helper tools (e.g. search_products, check_my_loyalty) cannot be enabled on their own; they become allowed when a function listing them in helpers is enabled.",
	],
});
command(["agents", "whatsapp-flows"], "GET", "/agents/{id}/whatsapp-flows", "List published WhatsApp Flows the agent's send_whatsapp_flow function can send.", {
	args: ["id"],
	pagination: "offset",
	gotchas: ["Use the returned id as flowId in send_whatsapp_flow config.whatsappFlows. Only Flows with available: true can be sent."],
});
command(["agents", "google-sheets"], "GET", "/agents/{id}/google-sheets", "List the Google Sheets picked in Marketplace, with tabs and column names, for the agent's Google Sheets functions.", {
	args: ["id"],
	pagination: "offset",
	gotchas: [
		"Use spreadsheetId (and optionally a tab title) in config.googleSheets of lookup_google_sheet_rows, add_google_sheet_row or update_google_sheet_row.",
		"Returns 409 when Google Sheets isn't connected. Connecting Google and picking sheets can only be done by an admin in the web app (Marketplace → Google Sheets); the CLI can't do it.",
		"--query tabs=false skips reading tabs from Google when you only need the ids.",
		"Row 1 of each tab holds the column names; the agent writes values by those names.",
	],
});
command(["agents", "playbook", "validate"], "POST", "/agents/{id}/playbook/validate", "Compile and check a Playbook without saving it.", {
	args: ["id"],
	body: true,
	mutation: false,
	gotchas: [
		"Body: { playbook: string }. Returns valid, characterCount/characterLimit, errors, warnings, and the compiled flows and steps.",
		"Run before every Playbook save; fix every error and review warnings first. A warning like \"Saving also allows the agent to use X\" (older agents whose tools are not managed through Functions yet) means the save will enable that tool: tell the user before saving.",
	],
});
command(["agents", "versions", "list"], "GET", "/agents/{id}/versions", "List saved behavior versions; published marks the live one.", { args: ["id"], pagination: "offset" });
command(["agents", "versions", "get"], "GET", "/agents/{id}/versions/{versionId}", "Get one version with its full behavior snapshot.", {
	args: ["id", "versionId"],
	gotchas: ["snapshot has playbook, role, tone, languageBehavior, fallbackBehavior, handoffSettings, functions, guidance, procedures, and knowledgeSources. Compare it with agents get before a restore."],
});
command(["agents", "versions", "restore"], "POST", "/agents/{id}/versions/{versionId}/restore", "Copy a saved version into the draft (a backup version is saved first).", {
	args: ["id", "versionId"],
	gotchas: [
		"Needs both ai_agents.update and ai_agents.manage_knowledge. Restore only with explicit user approval.",
		"Only changes the draft: live runs keep the published version until agents publish. Returns backupVersionId to roll back the restore and warnings to review.",
	],
});
command(["agents", "publish"], "POST", "/agents/{id}/publish", "Publish the reviewed AI agent draft.", {
	args: ["id"],
	gotchas: ["Live channels switch to this snapshot immediately. Test the draft first and publish only with explicit approval."],
});
command(["agents", "unpublish"], "DELETE", "/agents/{id}/publish", "Clear the published version so live runs use the current draft (instant mode).", {
	args: ["id"],
	gotchas: [
		"Live runs start using the current, possibly untested draft immediately and every later draft save goes live at once. Only with explicit user approval.",
		"Needs ai_agents.deploy. To roll back behavior instead, restore a version and publish it.",
	],
});
command(["agents", "runs", "list"], "GET", "/agents/{id}/runs", "List recent agent runs with status, cost, and errors.", { args: ["id"], pagination: "offset" });
command(["agents", "runs", "get"], "GET", "/agents/{id}/runs/{runId}", "Get one run's reply, tool calls, knowledge used, procedure runs, and trace.", {
	args: ["id", "runId"],
	gotchas: ["transcript is present only when you can see that Inbox conversation; inputPreview/outputPreview appear only on tool trace steps."],
});
command(["agents", "unresolved", "list"], "GET", "/agents/{id}/unresolved-questions", "List grouped questions the agent could not answer.", {
	args: ["id"],
	pagination: "offset",
	gotchas: [
		"Filter with --query status=new|reviewing|resolved|ignored. Needs ai_agents.manage_knowledge.",
		"Each group has examples (with runId) and suggestions; fix gaps with Knowledge, not by inventing answers in the Playbook.",
	],
});
command(["agents", "unresolved", "update"], "PATCH", "/agents/{id}/unresolved-questions/{groupId}", "Set the review status of an unresolved-question group.", {
	args: ["id", "groupId"],
	body: true,
	gotchas: ["Body: { status: new|reviewing|resolved|ignored }. Mark resolved only after the Knowledge or Playbook fix is saved."],
});
command(["agents", "feedback"], "GET", "/agents/{id}/answer-feedback", "Summarize thumbs-up/down feedback on the agent's replies, clustered by reason.", {
	args: ["id"],
	gotchas: [
		"--query days=N picks the window (1–180, default 30); --limit sets the number of clusters (1–50, default 10). Needs ai_agents.manage_knowledge.",
		"Returns stats (positive, negative, negativeRate, byReason) and clusters with examples and conversationIds.",
	],
});
command(["agents", "deployments", "list"], "GET", "/agents/{id}/deployments", "List sanitized AI agent deployments.", { args: ["id"], pagination: "offset" });
command(["agents", "deployments"], "GET", "/agents/{id}/deployments", "List sanitized AI agent deployments.", {
	args: ["id"],
	pagination: "offset",
	hidden: true,
	aliasOf: ["agents", "deployments", "list"],
});
command(["agents", "deployments", "targets"], "GET", "/agents/{id}/deployment-targets", "List Inbox channels the agent can be deployed to.", {
	args: ["id"],
	pagination: "offset",
	gotchas: ["Tickets are always available as { targetType: \"ticket\", targetId: null } and are not listed."],
});
command(["agents", "deployments", "create"], "POST", "/agents/{id}/deployments", "Deploy the agent to an Inbox channel, all Inbox channels, or Tickets.", {
	args: ["id"],
	body: true,
	gotchas: [
		"Body: { targetType: inbox_channel|ticket, targetId?: string|null, mode?, enabled? }. inbox_channel: targetId is a channel from agents deployments targets, or null for all Inbox channels. ticket: targetId must be null.",
		"mode: auto_reply|suggest_reply|internal_note|action_only|triage_only (default auto_reply for Inbox, suggest_reply for tickets). auto_reply answers real customers: confirm the agent is published and tested.",
		"Needs ai_agents.deploy.",
	],
});
command(["agents", "deployments", "update"], "PATCH", "/agents/{id}/deployments/{deploymentId}", "Change a deployment's mode or turn it on or off.", {
	args: ["id", "deploymentId"],
	body: true,
	gotchas: ["Body: { mode?, enabled? }. Needs ai_agents.deploy."],
});
command(["agents", "deployments", "delete"], "DELETE", "/agents/{id}/deployments/{deploymentId}", "Remove a deployment; the agent stops working on that target.", {
	args: ["id", "deploymentId"],
	gotchas: ["Needs ai_agents.deploy. To pause instead, update it with { enabled: false }."],
});
command(["agents", "guidance", "list"], "GET", "/agents/{id}/guidance", "List the agent's always-on guidance rules.", { args: ["id"], pagination: "offset" });
command(["agents", "guidance", "create"], "POST", "/agents/{id}/guidance", "Add an always-on guidance rule.", {
	args: ["id"],
	body: true,
	gotchas: [
		"Body: { category, title, instruction, channel?, priority?, enabled? }; category: communication_style|clarification|content_sources|escalation|policy.",
		"Guidance is a short standing rule. Facts belong in Knowledge; multi-step flows belong in the Playbook.",
	],
});
command(["agents", "guidance", "update"], "PATCH", "/agents/{id}/guidance/{guidanceId}", "Edit or toggle a guidance rule.", { args: ["id", "guidanceId"], body: true });
command(["agents", "guidance", "delete"], "DELETE", "/agents/{id}/guidance/{guidanceId}", "Delete a guidance rule.", { args: ["id", "guidanceId"] });
command(["agents", "procedures", "list"], "GET", "/agents/{id}/procedures", "List the agent's procedures (deterministic multi-step flows).", {
	args: ["id"],
	pagination: "offset",
	gotchas: ["source: playbook procedures are compiled from Playbook flows; change them by editing the Playbook."],
});
command(["agents", "procedures", "get"], "GET", "/agents/{id}/procedures/{procedureId}", "Get one procedure with its steps.", { args: ["id", "procedureId"] });
const PROCEDURE_BODY_GOTCHAS = [
	"Body: { name, description?, status?, trigger?, triggerIntents?, channels?, modes?, steps }. steps: { type: \"collect_fields\", fields, required? } | { type: \"tool\", name, required?, requiresApproval?, config? } | { type: \"instruction\", text }.",
	"Tool steps must name a tool agents tools lists with allowed: true, or the server returns 422.",
	"Prefer a Playbook flow when the user edits behavior in the Playbook; create manual procedures only when asked.",
];
command(["agents", "procedures", "create"], "POST", "/agents/{id}/procedures", "Create a manual procedure.", { args: ["id"], body: true, gotchas: PROCEDURE_BODY_GOTCHAS });
command(["agents", "procedures", "update"], "PATCH", "/agents/{id}/procedures/{procedureId}", "Edit a manual procedure.", {
	args: ["id", "procedureId"],
	body: true,
	gotchas: ["Procedures with source: playbook return 409: edit the Playbook flow instead.", ...PROCEDURE_BODY_GOTCHAS.slice(0, 2)],
});
command(["agents", "procedures", "delete"], "DELETE", "/agents/{id}/procedures/{procedureId}", "Delete a manual procedure.", {
	args: ["id", "procedureId"],
	gotchas: ["Procedures with source: playbook return 409: remove the flow from the Playbook instead."],
});
command(["agents", "knowledge", "list"], "GET", "/agents/{id}/knowledge-sources", "List an AI agent's knowledge sources.", { args: ["id"], pagination: "offset" });
command(["agents", "knowledge", "add"], "POST", "/agents/{id}/knowledge-sources", "Add an AI agent knowledge source.", { args: ["id"], body: true });
command(["agents", "knowledge", "delete"], "DELETE", "/agents/{id}/knowledge-sources/{sourceId}", "Remove an AI agent knowledge source.", { args: ["id", "sourceId"] });
command(["agents", "knowledge", "reindex"], "POST", "/agents/{id}/knowledge-sources/{sourceId}/reindex", "Reindex or resync an AI agent knowledge source.", { args: ["id", "sourceId"] });
command(["agents", "test", "start"], "POST", "/agents/{id}/test-conversations", "Start an isolated draft test conversation with simulated write actions.", { args: ["id"], body: true });
command(["agents", "test", "messages"], "GET", "/agents/{id}/test-conversations/{conversationId}/messages", "List messages in an AI agent test conversation.", { args: ["id", "conversationId"], pagination: "cursor" });
command(["agents", "test", "send"], "POST", "/agents/{id}/test-conversations/{conversationId}/messages", "Send a customer-side message into an AI agent test conversation.", { args: ["id", "conversationId"], body: true });
command(["imports", "list"], "GET", "/data/imports", "List import jobs.", {
	pagination: "offset",
});
command(["imports", "upload"], "POST", "/data/imports/upload", "Upload a CSV or XLSX import file.", {
	args: ["file"],
	file: true,
});
command(["imports", "create"], "POST", "/data/imports", "Create a pending import job.", {
	body: true,
});
command(["imports", "get"], "GET", "/data/imports/{id}", "Get an import job.", {
	args: ["id"],
});
command(["imports", "update"], "PATCH", "/data/imports/{id}", "Configure a pending import job.", {
	args: ["id"],
	body: true,
});
command(["imports", "validate"], "POST", "/data/imports/{id}/validate", "Dry-run validate a pending import job.", {
	args: ["id"],
	mutation: false,
});
command(["imports", "start"], "POST", "/data/imports/{id}/start", "Start a validated import job.", {
	args: ["id"],
});
command(["imports", "delete"], "DELETE", "/data/imports/{id}", "Delete a non-processing import job.", {
	args: ["id"],
});
command(
	["exports", "create"],
	"POST",
	"/data/exports",
	"Create an export job.",
	{ body: true },
);
command(["exports", "list"], "GET", "/data/exports", "List export jobs.", {
	pagination: "offset",
});
command(["exports", "get"], "GET", "/data/exports/{id}", "Get an export job.", {
	args: ["id"],
});

const HELP = `repzo — agent-friendly CLI for the Repzo Workstation public API

Usage:
  repzo <resource> <action> [ids...] [options]
  repzo inbox conversations reply CONVERSATION_ID --data @reply.json --dry-run
  repzo chat send CHANNEL_ID --data '{"body":"Hello","bodyFormat":"plain"}' --dry-run
  repzo reports execute --data @report.json
  repzo commands --json
  repzo auth login [--profile NAME]
  repzo auth login --token-stdin [--profile NAME]
  repzo auth login --support --profile support-NAME
  repzo setup agents|codex|claude [--force]
  repzo doctor | completion <bash|zsh|fish> | upgrade [--yes]

Common options:
  --profile NAME          Use a named profile
  --no-browser            Print the browser-login URL instead of opening it
  --query key=value       Repeatable query parameter
  --page N --limit N      Page controls (API maximum is 200)
  --all                   Fetch every offset/cursor page
  --data JSON|@file|@-    Request body
  --dry-run               Print a mutation without sending it
  --yes                   Confirm a mutation
  --idempotency-key KEY   Make mutation retries safe with a stable key
  --if-match ETAG         Reject a direct record mutation if the record changed
  --quiet                 Print only the response data
  --agent                 Print raw data and disable human-oriented envelopes
  --compact               Print compact JSON
  --agent --help          Return machine-readable help

REPZO_TOKEN and REPZO_BASE_URL override the selected profile. Browser login is the default; use --token-stdin for a Developer App key or CI. Tokens are never accepted as argv values.
Support agents: --support signs a separate profile in to a customer workspace that allows support access, acting as a member you pick in the browser. It ends after 8 hours or when the customer turns support access off. While it's live, changes must name --profile, and each command prints the workspace and member it runs as.`;

function writeJson(stream, value, compact = OUTPUT_OPTIONS.compact) {
	stream.write(`${JSON.stringify(value, null, compact ? 0 : 2)}\n`);
}

class CliFailure extends Error {
	constructor(payload, exitCode) {
		super(payload.error.message);
		this.payload = payload;
		this.exitCode = exitCode;
	}
}

function fail(message, options = {}) {
	const normalized =
		typeof options === "number" ? { exitCode: options } : options;
	const exitCode = normalized.exitCode || EXIT_CODES.usage;
	const code =
		normalized.code ||
		Object.entries(EXIT_CODES).find(([, value]) => value === exitCode)?.[0] ||
		"usage";
	throw new CliFailure(
		{
			ok: false,
			error: {
				code,
				message,
				...(normalized.hint ? { hint: normalized.hint } : {}),
				retryable: Boolean(normalized.retryable),
				...(normalized.status ? { status: normalized.status } : {}),
				...(normalized.details !== undefined
					? { details: normalized.details }
					: {}),
			},
		},
		exitCode,
	);
}

function withoutSuccessFlag(value) {
	if (
		value &&
		typeof value === "object" &&
		!Array.isArray(value) &&
		value.ok === true
	) {
		const { ok: _ok, ...rest } = value;
		return rest;
	}
	return value;
}

function normalizeSuccess(value) {
	const clean = withoutSuccessFlag(value);
	if (
		clean &&
		typeof clean === "object" &&
		!Array.isArray(clean) &&
		Object.hasOwn(clean, "data")
	) {
		const { data, meta, ...rest } = clean;
		return {
			data,
			meta: {
				...(meta && typeof meta === "object" ? meta : {}),
				...(Object.keys(rest).length ? { response: rest } : {}),
			},
		};
	}
	return { data: clean, meta: {} };
}

function quoteArgument(value) {
	const text = String(value);
	return /^[A-Za-z0-9._:@/-]+$/.test(text)
		? text
		: `'${text.replaceAll("'", `'\\''`)}'`;
}

function renderCommand(item, record) {
	if (!item) return null;
	const args = (item.args || []).map((name) => {
		const known = OUTPUT_CONTEXT?.args?.[name];
		if (known !== undefined) return quoteArgument(known);
		if (name === "name" && typeof record?.name === "string") return quoteArgument(record.name);
		if (record?.id !== undefined) return quoteArgument(record.id);
		return `<${name}>`;
	});
	return `repzo ${item.tokens.join(" ")}${args.length ? ` ${args.join(" ")}` : ""}`;
}

function siblingCommand(action) {
	const current = OUTPUT_CONTEXT?.item;
	if (!current) return null;
	const prefix = current.tokens.slice(0, -1);
	return COMMANDS.find(
		(item) =>
			item.tokens.length === prefix.length + 1 &&
			prefix.every((token, index) => item.tokens[index] === token) &&
			item.tokens.at(-1) === action,
	);
}

function breadcrumb(action, cmd, description) {
	return cmd ? { action, cmd, description } : null;
}

function renderNextPageCommand(item, page) {
	const parts = [renderCommand(item)];
	for (const query of OUTPUT_OPTIONS.query || [])
		parts.push("--query", quoteArgument(query));
	for (const name of ["q", "limit", "profile"])
		if (OUTPUT_OPTIONS[name] !== undefined)
			parts.push(`--${name}`, quoteArgument(OUTPUT_OPTIONS[name]));
	parts.push("--page", String(page));
	return parts.join(" ");
}

// Next steps through a Send campaign's life: draft → test → skip-preview →
// launch → deliveries. Rendered from the returned id, so a clone points at the copy.
function sendCampaignBreadcrumbs(current, data) {
	const name = current.tokens.join(" ");
	if (!name.startsWith("send campaigns ") || !data || typeof data !== "object" || Array.isArray(data) || !data.id) return null;
	const action = current.tokens.at(-1);
	const id = quoteArgument(data.id);
	const run = (verb, extra = "") => `repzo send campaigns ${verb} ${id}${extra}`;
	if (["create", "update", "clone"].includes(action) || (action === "get" && data.status === "draft"))
		return [
			breadcrumb("test", run("test", ` --data '{"identifier":"<email-or-phone>"}'`), "Send yourself a test first"),
			breadcrumb("skip_preview", run("skip-preview"), "See who would be skipped, and why"),
			breadcrumb("launch", run("launch"), "Launch the campaign once the test looks right"),
			action === "get" ? null : breadcrumb("get", run("get"), "Read the campaign"),
		].filter(Boolean);
	if (["launch", "resume", "approve"].includes(action)) {
		if (data.status === "pending_approval")
			return [
				breadcrumb("get", run("get"), "Waiting for approval; check its status"),
				breadcrumb("approve", run("approve"), "Approve it, if you are an approver"),
			];
		return [
			breadcrumb("get", run("get"), "Read the campaign and its stats"),
			breadcrumb("deliveries", run("deliveries"), "List deliveries"),
		];
	}
	if (["pause", "complete", "archive", "reject"].includes(action))
		return [breadcrumb("get", run("get"), "Read the campaign")];
	if (action === "get")
		return [
			breadcrumb("deliveries", run("deliveries"), "List deliveries"),
			breadcrumb("list", "repzo send campaigns list", "Return to the campaign list"),
		];
	return null;
}

function inferBreadcrumbs(data, meta) {
	const current = OUTPUT_CONTEXT?.item;
	if (!current) {
		const first = OUTPUT_POSITIONALS[0];
		if (first === "auth")
			return [
				breadcrumb("diagnose", "repzo doctor", "Verify the active profile"),
				breadcrumb("list_profiles", "repzo profiles list", "List profiles"),
			].filter(Boolean);
		if (first === "commands")
			return [
				breadcrumb(
					"inspect_api",
					"repzo openapi --quiet",
					"Inspect the live API contract",
				),
			].filter(Boolean);
		if (first === "setup" || first === "doctor")
			return [
				breadcrumb("auth_status", "repzo auth status", "Check authentication"),
			].filter(Boolean);
		return [];
	}

	const action = current.tokens.at(-1);
	const records = Array.isArray(data) ? data : [data];
	const get = siblingCommand("get");
	const list = siblingCommand("list");
	const breadcrumbs = [];
	if (action === "merge" && data?.primaryId && get) {
		breadcrumbs.push(breadcrumb("get", renderCommand(get, { id: data.primaryId }), "Verify the merged primary record"));
	}
	if (action === "bulk-update" && get && Array.isArray(data?.results)) {
		for (const record of data.results.filter((item) => item.success).slice(0, 3)) {
			breadcrumbs.push(breadcrumb("get", renderCommand(get, record), "Verify the updated record"));
		}
	}
	const campaignCrumbs = sendCampaignBreadcrumbs(current, data);
	if (campaignCrumbs) return campaignCrumbs;
	const eventGet = COMMANDS.find((item) => item.tokens.join(" ") === "send events get");
	if (current.tokens.join(" ") === "send event" && data?.id && eventGet) {
		breadcrumbs.push(breadcrumb("get", renderCommand(eventGet, data), "Read the recorded event"));
	}
	if (current.tokens.join(" ") === "send events batch" && get && Array.isArray(data?.results)) {
		for (const result of data.results.filter((item) => item?.status === "recorded" && item.id).slice(0, 3)) {
			breadcrumbs.push(breadcrumb("get", renderCommand(get, result), "Read a recorded event"));
		}
	}
	if (action === "list" && get) {
		for (const record of records.slice(0, 3)) {
			if (!record || typeof record !== "object" || !record.id) continue;
			breadcrumbs.push(
				breadcrumb(
					"get",
					renderCommand(get, record),
					`Get ${record.name || record.title || record.id}`,
				),
			);
		}
	}
	const record =
		!Array.isArray(data) && data && typeof data === "object" ? data : null;
	if (!["delete", "get"].includes(action) && record?.id && get)
		breadcrumbs.push(
			breadcrumb(
				"get",
				renderCommand(get, record),
				"Read the resulting record",
			),
		);
	if (action !== "list" && list)
		breadcrumbs.push(
			breadcrumb("list", renderCommand(list), "Return to the resource list"),
		);
	if (meta?.hasNextPage && meta.page)
		breadcrumbs.push(
			breadcrumb(
				"next_page",
				renderNextPageCommand(current, Number(meta.page) + 1),
				"Fetch the next page",
			),
		);
	return breadcrumbs.filter(Boolean);
}

function inferSummary(data) {
	if (Array.isArray(data))
		return `${data.length} result${data.length === 1 ? "" : "s"}`;
	if (data?.commands && Array.isArray(data.commands))
		return `${data.commands.length} commands`;
	if (data?.profiles && Array.isArray(data.profiles))
		return `${data.profiles.length} profiles`;
	if (data?.checks && Array.isArray(data.checks)) {
		const passed = data.checks.filter((check) => check.ok).length;
		return `${passed}/${data.checks.length} checks passed`;
	}
	if (OUTPUT_CONTEXT?.item?.tokens.at(-2) === "merge" && data?.preview === true && data.primaryId)
		return `Merge preview: ${data.mergedIds?.length ?? 0} record(s) into ${data.primaryId}; nothing was saved`;
	if (OUTPUT_CONTEXT?.item?.tokens.at(-1) === "merge" && data?.preview === false && data.primaryId)
		return `Merged ${data.mergedIds?.length ?? 0} record(s) into ${data.primaryId}`;
	if (OUTPUT_CONTEXT?.item?.tokens.at(-1) === "bulk-update" && Array.isArray(data?.results))
		return `${data.succeeded}/${data.total} records updated; ${data.failed} failed`;
	if (data?.dryRun) return `${data.method} request previewed; nothing was sent`;
	const commandName = OUTPUT_CONTEXT?.item?.tokens.join(" ");
	if (commandName === "send campaigns launch" && data?.status === "pending_approval")
		return "Campaign is waiting for approval; it sends once an approver approves it";
	if (commandName?.startsWith("send campaigns ") && data?.id && typeof data.status === "string")
		return `${OUTPUT_CONTEXT.item.description.replace(/\.$/, "")}: status ${data.status}`;
	if (commandName === "send events batch" && Array.isArray(data?.results))
		return `${data.recorded ?? 0} recorded, ${data.duplicates ?? 0} duplicate, ${data.rejected ?? 0} rejected of ${data.results.length} events`;
	if (commandName === "send event" && typeof data?.duplicate === "boolean")
		return data.duplicate
			? "Duplicate: an event with this name and dedupeKey was already recorded; nothing new was recorded"
			: "Event recorded";
	return (
		OUTPUT_CONTEXT?.item?.description?.replace(/\.$/, "") || "Command completed"
	);
}

function json(value, compact = OUTPUT_OPTIONS.compact, presentation = {}) {
	const { data, meta } = normalizeSuccess(value);
	const responseMeta = value && typeof value === "object" ? RESPONSE_META.get(value) : undefined;
	if (
		OUTPUT_OPTIONS.quiet ||
		(OUTPUT_OPTIONS.agent && !presentation.envelope)
	) {
		writeJson(process.stdout, data, compact);
		return;
	}
	const command = OUTPUT_POSITIONALS.length
		? `repzo ${OUTPUT_POSITIONALS.map(quoteArgument).join(" ")}`
		: "repzo";
	writeJson(
		process.stdout,
		{
			ok: presentation.ok ?? true,
			data,
			summary: presentation.summary || inferSummary(data),
			breadcrumbs: presentation.breadcrumbs || inferBreadcrumbs(data, meta),
			meta: {
				...meta,
				...responseMeta,
				command,
				...(OUTPUT_TARGET ? { target: OUTPUT_TARGET } : {}),
			},
		},
		compact,
	);
}
function sleep(ms) {
	return new Promise((done) => setTimeout(done, ms));
}
function exists(path) {
	return access(path, fsConstants.F_OK).then(
		() => true,
		() => false,
	);
}

function parseArgs(argv) {
	const positionals = [];
	const options = { query: [] };
	const flags = new Set([
		"yes",
		"dry-run",
		"compact",
		"quiet",
		"help",
		"agent",
		"json",
		"all",
		"force",
		"token-stdin",
		"no-retry",
		"no-browser",
		"support",
		"version",
	]);
	const values = new Set([
		"base-url",
		"cursor",
		"data",
		"idempotency-key",
		"if-match",
		"limit",
		"output",
		"page",
		"profile",
		"q",
		"query",
	]);
	for (let index = 0; index < argv.length; index += 1) {
		const value = argv[index];
		if (!value.startsWith("--")) {
			positionals.push(value);
			continue;
		}
		const equalsAt = value.indexOf("=");
		const name = value.slice(2, equalsAt < 0 ? undefined : equalsAt);
		if (name === "token")
			fail(
				"For safety, tokens cannot be passed on the command line. Use auth login interactively or --token-stdin.",
			);
		if (flags.has(name)) {
			options[name] = true;
			continue;
		}
		if (!values.has(name))
			fail(`Unknown option: --${name}`, {
				hint: "Run repzo --help or use --agent --help for machine-readable discovery.",
			});
		const next = equalsAt < 0 ? argv[index + 1] : value.slice(equalsAt + 1);
		if (next === undefined || (equalsAt < 0 && next.startsWith("--")))
			fail(`Missing value for --${name}`);
		if (equalsAt < 0) index += 1;
		if (name === "query") options.query.push(next);
		else options[name] = next;
	}
	return { positionals, options };
}

async function readJson(path, fallback) {
	try {
		return JSON.parse(await readFile(path, "utf8"));
	} catch (error) {
		if (error.code === "ENOENT") return fallback;
		fail(`Could not read ${path}: ${error.message}`);
	}
}
async function writePrivateJson(path, value) {
	await mkdir(dirname(path), { recursive: true, mode: 0o700 });
	const temporary = `${path}.${process.pid}.tmp`;
	await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, {
		mode: 0o600,
	});
	await chmod(temporary, 0o600);
	await rename(temporary, path);
}
async function loadProfiles() {
	return readJson(PROFILE_FILE, { defaultProfile: "default", profiles: {} });
}
async function saveProfiles(config) {
	await writePrivateJson(PROFILE_FILE, config);
}

async function keychain(action, profile, token) {
	if (
		process.platform !== "darwin" ||
		process.env.REPZO_CREDENTIAL_BACKEND === "file"
	)
		return null;
	try {
		if (action === "get")
			return (
				await execFileAsync("security", [
					"find-generic-password",
					"-s",
					KEYCHAIN_SERVICE,
					"-a",
					profile,
					"-w",
				])
			).stdout.trim();
		if (action === "set") {
			await setMacOSKeychainCredential(KEYCHAIN_SERVICE, profile, token);
			return true;
		}
		if (action === "delete") {
			await execFileAsync("security", [
				"delete-generic-password",
				"-s",
				KEYCHAIN_SERVICE,
				"-a",
				profile,
			]);
			return true;
		}
	} catch {
		return null;
	}
	return null;
}
async function getCredential(profile) {
	const stored = await keychain("get", profile);
	if (stored) return stored;
	return (await readJson(SECRET_FILE, {}))[profile];
}
async function setCredential(profile, token) {
	if (await keychain("set", profile, token)) {
		const secrets = await readJson(SECRET_FILE, {});
		if (profile in secrets) {
			delete secrets[profile];
			await writePrivateJson(SECRET_FILE, secrets);
		}
		return "macOS Keychain";
	}
	const secrets = await readJson(SECRET_FILE, {});
	secrets[profile] = token;
	await writePrivateJson(SECRET_FILE, secrets);
	return `a mode-0600 credential file at ${SECRET_FILE}`;
}
async function deleteCredential(profile) {
	await keychain("delete", profile);
	const secrets = await readJson(SECRET_FILE, {});
	if (profile in secrets) {
		delete secrets[profile];
		await writePrivateJson(SECRET_FILE, secrets);
	}
}

async function readStdin() {
	let value = "";
	process.stdin.setEncoding("utf8");
	for await (const chunk of process.stdin) value += chunk;
	return value;
}
async function readBody(source) {
	if (!source) return undefined;
	let raw;
	try {
		raw =
			source === "@-"
				? await readStdin()
				: source.startsWith("@")
					? await readFile(source.slice(1), "utf8")
					: source;
	} catch (error) {
		fail(`Could not read request body: ${error.message}`, {
			hint: "Check the @file path or pass @- to read JSON from stdin.",
		});
	}
	try {
		return JSON.parse(raw);
	} catch (error) {
		fail(`Invalid JSON body: ${error.message}`);
	}
}

function publicCommand(item) {
	const args = item.args || [];
	const mutation = item.mutation ?? !["GET", "HEAD", "OPTIONS"].includes(item.method);
	return {
		command: item.tokens.join(" "),
		description: item.description,
		method: item.method,
		path: item.path,
		arguments: args,
		requiresBody: Boolean(item.body),
		requiresFile: Boolean(item.file),
		mutation,
		pagination: item.pagination || null,
		gotchas: [
			...(mutation
				? ["Preview with --dry-run; sending requires --yes."]
				: []),
			...(item.body ? ["The request body is strict JSON."] : []),
			...(item.tokens.at(-1) === "bulk-update" ? [
				"Body: { ids: [UUID, ...], updates: { field: value, ... } }; 1–500 unique IDs.",
				"HTTP success can include per-record failures: inspect failed and results. Updates are not atomic.",
				"Use --idempotency-key for retries. --if-match is not supported.",
			] : []),
			...(item.pagination
				? ["Use --all only when the complete set is required."]
				: []),
			...(item.gotchas || []),
		],
		usage: `repzo ${item.tokens.join(" ")}${args.map((arg) => ` <${arg}>`).join("")}${item.body ? " --data <json|@file|@->" : ""}`,
	};
}
function catalog(prefix = []) {
	return COMMANDS.filter((item) =>
		!item.hidden &&
		prefix.every((token, index) => item.tokens[index] === token),
	).map(publicCommand);
}

function parseStoredCredential(value) {
	if (!value) return null;
	if (value.startsWith("foxa-") || value.startsWith("foxu-")) {
		return {
			type: value.startsWith("foxa-") ? "api_key" : "access_token",
			accessToken: value,
		};
	}
	try {
		const parsed = JSON.parse(value);
		if (parsed?.version === 1 && parsed?.type === "oauth" && parsed.accessToken)
			return parsed;
	} catch {
		// Legacy or corrupted credentials are reported by the normal auth checks.
	}
	return { type: "unknown", accessToken: value };
}

// Who a login acts as, from the token response. Kept on the profile (not with
// the secret) so every command can name it without reading the keychain.
function oauthTarget(payload) {
	if (!payload?.workspace?.id) return undefined;
	return {
		workspace: {
			id: payload.workspace.id,
			name: payload.workspace.name || null,
			slug: payload.workspace.slug || null,
		},
		actingAs: {
			id: payload.user?.id || null,
			email: payload.user?.email || null,
			name: payload.user?.name || null,
		},
		support: payload.support
			? { expiresAt: payload.support.expires_at || null }
			: null,
	};
}

// A support login stays live until it expires or is signed out (which removes
// the profile). Logins from before the target was stored have no expiry here.
function supportLoginLive(value, now = Date.now()) {
	if (value?.authType !== "support") return false;
	const expiresAt = value.target?.support?.expiresAt;
	return !expiresAt || Date.parse(expiresAt) > now;
}

function liveSupportProfiles(config) {
	return Object.entries(config.profiles)
		.filter(([, value]) => supportLoginLive(value))
		.map(([name]) => name);
}

function targetSummary(name, value) {
	const target = value?.target;
	return {
		profile: name,
		workspace: target?.workspace?.name || target?.workspace?.slug || null,
		actingAs: target?.actingAs?.email || target?.actingAs?.name || null,
		support: value?.authType === "support",
		...(target?.support?.expiresAt
			? { supportEndsAt: target.support.expiresAt }
			: {}),
	};
}

function targetLine(summary) {
	const parts = [summary.workspace || `profile ${summary.profile}`];
	if (summary.support) {
		parts.push("SUPPORT", `acting as ${summary.actingAs || "the member you picked"}`);
	} else parts.push(summary.actingAs ? `you (${summary.actingAs})` : "you");
	if (summary.workspace) parts.push(`profile ${summary.profile}`);
	if (summary.supportEndsAt)
		parts.push(`ends ${new Date(summary.supportEndsAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`);
	return `→ ${parts.join(" · ")}`;
}

async function forgetSupportProfile(config, name) {
	await deleteCredential(name);
	delete config.profiles[name];
	if (config.defaultProfile === name)
		config.defaultProfile =
			Object.keys(config.profiles).find(
				(other) => config.profiles[other].authType !== "support",
			) || "default";
	await saveProfiles(config);
}

function serializeOAuthCredential(payload) {
	return JSON.stringify({
		version: 1,
		type: "oauth",
		accessToken: payload.access_token,
		refreshToken: payload.refresh_token,
		expiresAt: Date.now() + Number(payload.expires_in || 3600) * 1000,
		scopes: String(payload.scope || "")
			.split(/\s+/)
			.filter(Boolean),
	});
}

async function postOAuth(origin, path, values) {
	const oauthOrigin = origin.replace(/\/api\/v1\/?$/, "").replace(/\/+$/, "");
	const response = await fetch(`${oauthOrigin}${path}`, {
		method: "POST",
		headers: {
			Accept: "application/json",
			"Content-Type": "application/x-www-form-urlencoded",
		},
		body: new URLSearchParams(values),
	});
	const body = await response.json().catch(() => ({}));
	if (!response.ok) {
		fail(
			body.error_description ||
				body.error ||
				`OAuth request failed with HTTP ${response.status}.`,
			{
				code: "auth",
				exitCode: EXIT_CODES.auth,
				hint: "Run repzo auth login again.",
			},
		);
	}
	return body;
}

async function refreshOAuthCredential(profile, origin, credential) {
	if (!credential.refreshToken) return credential.accessToken;
	const config = await loadProfiles();
	let payload;
	try {
		payload = await postOAuth(origin, "/api/v1/oauth/token", {
			grant_type: "refresh_token",
			refresh_token: credential.refreshToken,
			client_id: CLI_OAUTH_CLIENT_ID,
		});
	} catch (error) {
		// An ended support login must stop counting as live, or every later
		// write without --profile would keep asking about it.
		if (error instanceof CliFailure && config.profiles[profile]?.authType === "support") {
			await forgetSupportProfile(config, profile);
			fail(error.payload.error.message, {
				code: "auth",
				exitCode: EXIT_CODES.auth,
				hint: `Support login '${profile}' ended and was removed. Run repzo auth login --support --profile ${profile} to start a new one.`,
			});
		}
		throw error;
	}
	await setCredential(profile, serializeOAuthCredential(payload));
	const target = oauthTarget(payload);
	if (target && config.profiles[profile]) {
		config.profiles[profile].target = target;
		await saveProfiles(config);
	}
	return payload.access_token;
}

async function openExternalBrowser(url) {
	const command =
		process.platform === "darwin"
			? "open"
			: process.platform === "win32"
				? "cmd"
				: "xdg-open";
	const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
	return new Promise((resolveOpen) => {
		const child = spawn(command, args, { detached: true, stdio: "ignore" });
		child.once("error", () => resolveOpen(false));
		child.once("spawn", () => {
			child.unref();
			resolveOpen(true);
		});
	});
}

async function waitForOAuthCallback() {
	const state = crypto.randomBytes(24).toString("base64url");
	const verifier = crypto.randomBytes(32).toString("base64url");
	const challenge = crypto
		.createHash("sha256")
		.update(verifier)
		.digest("base64url");
	let settle;
	const callback = new Promise((resolveCallback, rejectCallback) => {
		settle = { resolve: resolveCallback, reject: rejectCallback };
	});
	const server = http.createServer((req, res) => {
		const url = new URL(req.url || "/", "http://127.0.0.1");
		if (url.pathname !== CLI_OAUTH_CALLBACK_PATH) {
			res.writeHead(404).end("Not found");
			return;
		}
		res.setHeader("Content-Type", "text/html; charset=utf-8");
		res.setHeader("Cache-Control", "no-store");
		if (url.searchParams.get("state") !== state) {
			res
				.writeHead(400)
				.end(
					"<!doctype html><title>Repzo CLI</title><p>Authorization state did not match. Return to the terminal and try again.</p>",
				);
			settle.reject(new Error("Authorization state did not match."));
			return;
		}
		const error = url.searchParams.get("error");
		if (error) {
			res
				.writeHead(400)
				.end(
					"<!doctype html><title>Repzo CLI</title><p>Authorization was not completed. You can close this window.</p>",
				);
			settle.reject(
				new Error(url.searchParams.get("error_description") || error),
			);
			return;
		}
		const code = url.searchParams.get("code");
		if (!code) {
			res
				.writeHead(400)
				.end(
					"<!doctype html><title>Repzo CLI</title><p>The authorization code is missing.</p>",
				);
			settle.reject(new Error("The authorization code is missing."));
			return;
		}
		res
			.writeHead(200)
			.end(
				'<!doctype html><meta name=viewport content="width=device-width"><title>Repzo CLI authorized</title><style>body{font:16px system-ui;max-width:36rem;margin:15vh auto;padding:2rem;color:#18181b}h1{font-size:1.4rem}</style><h1>Repzo CLI is connected</h1><p>You can close this window and return to the terminal.</p>',
			);
		settle.resolve(code);
	});
	await new Promise((resolveListen, rejectListen) => {
		server.once("error", rejectListen);
		server.listen(0, "127.0.0.1", resolveListen);
	});
	const address = server.address();
	const redirectUri = `http://127.0.0.1:${address.port}${CLI_OAUTH_CALLBACK_PATH}`;
	const timeout = setTimeout(
		() => settle.reject(new Error("Authorization timed out.")),
		5 * 60 * 1000,
	);
	return {
		state,
		verifier,
		challenge,
		redirectUri,
		wait: async () => {
			try {
				return await callback;
			} finally {
				clearTimeout(timeout);
				server.close();
			}
		},
	};
}

async function browserLogin(origin, options = {}) {
	const flow = await waitForOAuthCallback();
	const authorize = new URL("/oauth/cli/authorize", origin);
	authorize.searchParams.set("response_type", "code");
	authorize.searchParams.set("client_id", CLI_OAUTH_CLIENT_ID);
	authorize.searchParams.set("redirect_uri", flow.redirectUri);
	authorize.searchParams.set("code_challenge", flow.challenge);
	authorize.searchParams.set("code_challenge_method", "S256");
	authorize.searchParams.set("state", flow.state);
	authorize.searchParams.set(
		"device_name",
		`${hostname()} (${process.platform})`,
	);
	if (options.support) authorize.searchParams.set("support", "1");
	process.stderr.write(
		`Opening ${authorize.origin} to authorize Repzo CLI...\n`,
	);
	if (
		options.open === false ||
		!(await openExternalBrowser(authorize.toString()))
	) {
		process.stderr.write(
			`Open this URL in your browser:\n${authorize.toString()}\n`,
		);
	}
	let code;
	try {
		code = await flow.wait();
	} catch (error) {
		fail(error.message, {
			code: "auth",
			exitCode: EXIT_CODES.auth,
			hint: "Run repzo auth login again.",
		});
	}
	return postOAuth(origin, "/api/v1/oauth/token", {
		grant_type: "authorization_code",
		code,
		redirect_uri: flow.redirectUri,
		client_id: CLI_OAUTH_CLIENT_ID,
		code_verifier: flow.verifier,
	});
}

async function packageVersion() {
	if (COMPILED_VERSION) return COMPILED_VERSION;
	try {
		return JSON.parse(await readFile(join(CLI_ROOT, "package.json"), "utf8"))
			.version;
	} catch {
		return "unknown";
	}
}

async function handleAuth(positionals, options) {
	const action = positionals[1] || "status";
	const config = await loadProfiles();
	const profile = String(options.profile || config.defaultProfile || "default");
	if (action === "login") {
		const baseUrl = String(
			options["base-url"] ||
				config.profiles[profile]?.baseUrl ||
				process.env.REPZO_BASE_URL ||
				DEFAULT_ORIGIN,
		).replace(/\/+$/, "");
		let storedCredential;
		let authType;
		let scopes;
		let target;
		if (options.support && (options["token-stdin"] || !options.profile))
			fail("Support login needs its own profile and browser login.", {
				code: "usage",
				exitCode: EXIT_CODES.usage,
				hint: "Run repzo auth login --support --profile support-<customer>, so it never replaces your own login.",
			});
		if (options["token-stdin"]) {
			const token = (await readStdin()).trim();
			if (!token.startsWith("foxa-"))
				fail("Token must be a foxa-* Developer API key.", {
					code: "auth",
					exitCode: EXIT_CODES.auth,
					hint: "Create a Developer App key in Workstation settings.",
				});
			storedCredential = token;
			authType = "developer_app";
		} else {
			const payload = await browserLogin(baseUrl, {
				open: !options["no-browser"],
				support: Boolean(options.support),
			});
			storedCredential = serializeOAuthCredential(payload);
			authType = options.support ? "support" : "browser";
			target = oauthTarget(payload);
			scopes = String(payload.scope || "")
				.split(/\s+/)
				.filter(Boolean);
		}
		const backend = await setCredential(profile, storedCredential);
		config.profiles[profile] = {
			baseUrl,
			credential: backend === "macOS Keychain" ? "keychain" : "file",
			authType,
			...(target ? { target } : {}),
		};
		// A support login is only ever used when named with --profile.
		if (!config.defaultProfile && authType !== "support")
			config.defaultProfile = profile;
		await saveProfiles(config);
		const summary = targetSummary(profile, config.profiles[profile]);
		json({
			ok: true,
			profile,
			baseUrl,
			authType,
			credentialStore: backend,
			...(target ? { workspace: summary.workspace, actingAs: summary.actingAs } : {}),
			...(scopes ? { scopes } : {}),
			...(authType === "support"
				? {
						note: `Acting as ${summary.actingAs || "the member you picked"}${summary.workspace ? ` in ${summary.workspace}` : ""}. Pass --profile ${profile} on every command for this customer; changes without --profile are refused while this login is live. It ends after 8 hours or when the customer turns support access off.`,
					}
				: {}),
		});
		return;
	}
	if (action === "logout") {
		const baseUrl = String(
			config.profiles[profile]?.baseUrl ||
				process.env.REPZO_BASE_URL ||
				DEFAULT_ORIGIN,
		).replace(/\/+$/, "");
		const credential = parseStoredCredential(await getCredential(profile));
		if (credential?.type === "oauth") {
			await postOAuth(baseUrl, "/api/v1/oauth/revoke", {
				token: credential.refreshToken || credential.accessToken,
				client_id: CLI_OAUTH_CLIENT_ID,
			}).catch(() => {});
		}
		if (config.profiles[profile]?.authType === "support")
			await forgetSupportProfile(config, profile);
		else await deleteCredential(profile);
		json({ ok: true, profile });
		return;
	}
	if (action === "status") {
		const stored = process.env.REPZO_TOKEN || (await getCredential(profile));
		const credential = parseStoredCredential(stored);
		const configured = Boolean(stored);
		json({
			profile,
			baseUrl:
				process.env.REPZO_BASE_URL ||
				config.profiles[profile]?.baseUrl ||
				DEFAULT_ORIGIN,
			authenticated: configured,
			authType: process.env.REPZO_TOKEN
				? "environment"
				: credential?.type || null,
			...(!process.env.REPZO_TOKEN && config.profiles[profile]?.authType === "support"
				? { support: true }
				: {}),
			...(!process.env.REPZO_TOKEN && config.profiles[profile]?.target
				? (({ workspace, actingAs, supportEndsAt }) => ({ workspace, actingAs, ...(supportEndsAt ? { supportEndsAt } : {}) }))(
						targetSummary(profile, config.profiles[profile]),
					)
				: {}),
			...(credential?.type === "oauth"
				? {
						expiresAt: Number.isFinite(Number(credential.expiresAt))
							? new Date(Number(credential.expiresAt)).toISOString()
							: null,
						scopes: credential.scopes || [],
					}
				: {}),
			source: process.env.REPZO_TOKEN
				? "environment"
				: configured
					? config.profiles[profile]?.credential || "file"
					: null,
		});
		return;
	}
	fail(`Unknown auth action: ${action}. Use login, status, or logout.`);
}

async function handleProfiles(positionals, options) {
	const action = positionals[1] || "list";
	const config = await loadProfiles();
	if (action === "list") {
		json({
			defaultProfile: config.defaultProfile,
			profiles: Object.entries(config.profiles).map(([name, value]) => ({
				name,
				baseUrl: value.baseUrl,
				credential: value.credential,
				active: name === config.defaultProfile,
				...(value.target ? (({ workspace, actingAs }) => ({ workspace, actingAs }))(targetSummary(name, value)) : {}),
				...(value.authType === "support"
					? { support: true, live: supportLoginLive(value) }
					: {}),
			})),
		});
		return;
	}
	const name = positionals[2] || options.profile;
	if (!name) fail(`Usage: repzo profiles ${action} <name>`);
	if (action === "use") {
		if (!config.profiles[name])
			fail(`Unknown profile: ${name}`, {
				code: "not_found",
				exitCode: EXIT_CODES.not_found,
				hint: "Run repzo profiles list to see configured profiles.",
			});
		if (config.profiles[name].authType === "support")
			fail(`'${name}' is a support login and can't be the default profile.`, {
				code: "usage",
				exitCode: EXIT_CODES.usage,
				hint: `Pass --profile ${name} on each command for this customer, so nothing reaches their workspace by accident.`,
			});
		config.defaultProfile = name;
		await saveProfiles(config);
		json({ ok: true, defaultProfile: name });
		return;
	}
	if (action === "delete") {
		if (!config.profiles[name])
			fail(`Unknown profile: ${name}`, {
				code: "not_found",
				exitCode: EXIT_CODES.not_found,
				hint: "Run repzo profiles list to see configured profiles.",
			});
		delete config.profiles[name];
		await deleteCredential(name);
		if (config.defaultProfile === name)
			config.defaultProfile = Object.keys(config.profiles)[0] || "default";
		await saveProfiles(config);
		json({ ok: true, deleted: name, defaultProfile: config.defaultProfile });
		return;
	}
	if (action === "show") {
		const value = config.profiles[name];
		if (!value)
			fail(`Unknown profile: ${name}`, {
				code: "not_found",
				exitCode: EXIT_CODES.not_found,
				hint: "Run repzo profiles list to see configured profiles.",
			});
		json({
			name,
			...value,
			active: name === config.defaultProfile,
			authenticated: Boolean(await getCredential(name)),
		});
		return;
	}
	fail(`Unknown profiles action: ${action}. Use list, show, use, or delete.`);
}

function sharedSkillDirectory(skillName = SKILL_NAMES[0]) {
	const agentsHome =
		process.env.REPZO_AGENTS_HOME || join(homedir(), ".agents");
	return join(agentsHome, "skills", skillName);
}

function agentSkillDirectory(target, skillName = SKILL_NAMES[0]) {
	return join(AGENT_TARGETS[target].home(), "skills", skillName);
}

async function pathInfo(targetPath) {
	try {
		return await lstat(targetPath);
	} catch (error) {
		if (error.code === "ENOENT") return null;
		throw error;
	}
}

async function installedSkillVersion(skillDirectory) {
	try {
		return (
			await readFile(join(skillDirectory, SKILL_VERSION_FILE), "utf8")
		).trim();
	} catch {
		return null;
	}
}

async function isRepzoSkill(skillDirectory, skillName = SKILL_NAMES[0]) {
	try {
		const contents = await readFile(join(skillDirectory, "SKILL.md"), "utf8");
		return new RegExp(`^---\\s*[\\s\\S]*?^name:\\s*${skillName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "m").test(contents);
	} catch {
		return false;
	}
}

async function removeReplaceableSkill(destination, force, skillName = SKILL_NAMES[0]) {
	const info = await pathInfo(destination);
	if (!info) return;
	const replaceable =
		(await exists(join(destination, SKILL_MANAGED_FILE))) ||
		(await isRepzoSkill(destination, skillName));
	if (!force && !replaceable)
		fail(
			`${destination} already exists and is not managed by Repzo. Re-run with --force to replace it.`,
		);
	await rm(destination, { recursive: true, force: true });
}

async function installSharedSkill(skillName, force = false) {
	const destination = sharedSkillDirectory(skillName);
	await removeReplaceableSkill(destination, force, skillName);
	await mkdir(destination, { recursive: true });
	for (const [name, contents] of Object.entries(EMBEDDED_SKILLS[skillName])) {
		const path = join(destination, name);
		await mkdir(dirname(path), { recursive: true });
		await writeFile(path, contents);
	}
	const version = await packageVersion();
	await writeFile(
		join(destination, SKILL_MANAGED_FILE),
		"Managed by the Repzo CLI. Re-run `repzo setup agents` to repair this installation.\n",
	);
	await writeFile(join(destination, SKILL_VERSION_FILE), `${version}\n`);
	return { name: skillName, destination, version };
}

async function connectAgentSkill(target, skillName, force = false) {
	const destination = agentSkillDirectory(target, skillName);
	const canonical = sharedSkillDirectory(skillName);
	const info = await pathInfo(destination);
	if (info?.isSymbolicLink()) {
		try {
			if ((await realpath(destination)) === (await realpath(canonical)))
				return { target, skill: skillName, destination, mode: "linked", unchanged: true };
		} catch {}
	}
	await removeReplaceableSkill(destination, force, skillName);
	await mkdir(dirname(destination), { recursive: true });
	try {
		const linkTarget =
			process.platform === "win32"
				? canonical
				: relative(dirname(destination), canonical);
		await symlink(
			linkTarget,
			destination,
			process.platform === "win32" ? "junction" : "dir",
		);
		return { target, skill: skillName, destination, mode: "linked", unchanged: false };
	} catch (error) {
		await cp(canonical, destination, { recursive: true });
		return {
			target,
			skill: skillName,
			destination,
			mode: "copied",
			unchanged: false,
			notice: `Could not create a skill link (${error.code || error.message}); copied the skill instead.`,
		};
	}
}

async function binaryAvailable(binary) {
	try {
		await execFileAsync(process.platform === "win32" ? "where" : "which", [
			binary,
		]);
		return true;
	} catch {
		return false;
	}
}

async function detectAgentTargets() {
	const detected = [];
	for (const [target, definition] of Object.entries(AGENT_TARGETS)) {
		const explicitHome =
			target === "codex" ? process.env.CODEX_HOME : process.env.CLAUDE_HOME;
		if (
			explicitHome ||
			(await exists(definition.home())) ||
			(await binaryAvailable(definition.binary))
		)
			detected.push(target);
	}
	return detected;
}

async function handleSetup(target, options) {
	if (!["agents", ...Object.keys(AGENT_TARGETS)].includes(target))
		fail("Usage: repzo setup agents|codex|claude [--force]");
	const targets = target === "agents" ? await detectAgentTargets() : [target];
	const sharedSkills = [];
	for (const skillName of SKILL_NAMES) sharedSkills.push(await installSharedSkill(skillName, options.force));
	const agents = [];
	for (const agentTarget of targets) {
		for (const skillName of SKILL_NAMES) agents.push(await connectAgentSkill(agentTarget, skillName, options.force));
	}
	json({
		shared: sharedSkills[0].destination,
		sharedSkills,
		version: sharedSkills[0].version,
		detected: targets,
		agents,
		invokeWith: "$repzo-workstation",
		skills: SKILL_NAMES.map((name) => `$${name}`),
		restartRequired: agents.length > 0,
		...(agents.length === 0
			? {
					notice:
						"Shared skill installed, but no supported agent was detected. Run repzo setup codex or repzo setup claude after installing one.",
				}
			: {}),
	});
}

async function refreshInstalledSkillsIfNeeded() {
	if (process.env.REPZO_DISABLE_SKILL_REFRESH === "1") return null;
	const canonical = sharedSkillDirectory(SKILL_NAMES[0]);
	if (!(await isRepzoSkill(canonical, SKILL_NAMES[0]))) return null;
	const currentVersion = await packageVersion();
	const installedVersion = await installedSkillVersion(canonical);
	if (currentVersion === "unknown" || installedVersion === currentVersion)
		return null;
	const existingTargets = [];
	for (const target of Object.keys(AGENT_TARGETS)) {
		if (await pathInfo(agentSkillDirectory(target, SKILL_NAMES[0])))
			existingTargets.push(target);
	}
	for (const skillName of SKILL_NAMES) await installSharedSkill(skillName, true);
	const agents = [];
	for (const target of existingTargets) {
		for (const skillName of SKILL_NAMES) agents.push(await connectAgentSkill(target, skillName, true));
	}
	return {
		from: installedVersion,
		to: currentVersion,
		agents: [...new Set(agents.map((entry) => entry.target))],
	};
}

function completion(shell) {
	const roots = [...new Set(COMMANDS.map((item) => item.tokens[0]))]
		.sort()
		.join(" ");
	const utility =
		"auth profiles commands openapi request setup doctor completion upgrade";
	if (shell === "zsh")
		return `#compdef repzo\n_repzo() { local -a commands; commands=(${roots} ${utility}); _describe 'command' commands; }\ncompdef _repzo repzo`;
	if (shell === "bash")
		return `_repzo_complete() { local commands='${roots} ${utility}'; COMPREPLY=( $(compgen -W "$commands" -- "\${COMP_WORDS[COMP_CWORD]}") ); }\ncomplete -F _repzo_complete repzo`;
	if (shell === "fish")
		return `complete -c repzo -f\ncomplete -c repzo -n '__fish_use_subcommand' -a '${roots} ${utility}'`;
	fail("Usage: repzo completion <bash|zsh|fish>");
}

async function resolveProfile(options, { mutating = false } = {}) {
	const config = await loadProfiles();
	const profile = String(options.profile || config.defaultProfile || "default");
	if (!process.env.REPZO_TOKEN) guardSupportTarget(config, profile, options, mutating);
	const origin = String(
		options["base-url"] ||
			process.env.REPZO_BASE_URL ||
			config.profiles[profile]?.baseUrl ||
			DEFAULT_ORIGIN,
	).replace(/\/+$/, "");
	const rawCredential =
		process.env.REPZO_TOKEN || (await getCredential(profile));
	const credential = parseStoredCredential(rawCredential);
	let token = credential?.accessToken;
	if (
		!process.env.REPZO_TOKEN &&
		credential?.type === "oauth" &&
		Number(credential.expiresAt || 0) <= Date.now() + 60_000
	) {
		token = await refreshOAuthCredential(profile, origin, credential);
	}
	return {
		profile,
		origin,
		apiRoot: origin.endsWith("/api/v1") ? origin : `${origin}/api/v1`,
		token,
	};
}

// While a support login is live, the CLI never guesses between it and the
// agent's own login: a change must name its profile, and every command says
// which workspace and member it runs as.
function guardSupportTarget(config, profile, options, mutating) {
	const live = liveSupportProfiles(config);
	const value = config.profiles[profile];
	if (!options.profile && value?.authType === "support")
		fail(`The default profile '${profile}' is a support login.`, {
			code: "usage",
			exitCode: EXIT_CODES.usage,
			hint: `Pass --profile ${profile} for the customer, or run repzo profiles use <your-profile> to pick your own login as the default.`,
		});
	if (!options.profile && mutating && live.length) {
		const logins = live
			.map((name) => {
				const summary = targetSummary(name, config.profiles[name]);
				return `${name}${summary.workspace ? ` (${summary.workspace}${summary.actingAs ? `, acting as ${summary.actingAs}` : ""})` : ""}`;
			})
			.join(", ");
		fail(`You have a live support login: ${logins}. Say which login this change is for.`, {
			code: "usage",
			exitCode: EXIT_CODES.usage,
			hint: `Add --profile ${live[0]} for the customer, or --profile ${profile} for your own workspace. Done with the customer? Run repzo auth logout --profile ${live[0]}.`,
			details: { liveSupportProfiles: live, defaultProfile: profile },
		});
	}
	if (value?.target || value?.authType === "support")
		OUTPUT_TARGET = targetSummary(profile, value);
	if ((live.length || value?.authType === "support") && !TARGET_ANNOUNCED) {
		TARGET_ANNOUNCED = true;
		process.stderr.write(`${targetLine(targetSummary(profile, value))}\n`);
	}
}

async function fetchWithRetry(url, init, options = {}) {
	const method = String(init.method || "GET").toUpperCase();
	const retrySafe = ["GET", "HEAD", "OPTIONS"].includes(method);
	const maxAttempts = options.retry === false || !retrySafe ? 1 : 4;
	let response;
	for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
		try {
			response = await fetch(url, init);
		} catch (error) {
			if (attempt === maxAttempts) throw error;
			await sleep(250 * 2 ** (attempt - 1));
			continue;
		}
		if (!RETRYABLE_STATUS.has(response.status) || attempt === maxAttempts)
			return response;
		const retryAfter = Number(response.headers.get("retry-after"));
		const delay =
			Number.isFinite(retryAfter) && retryAfter > 0
				? retryAfter * 1000
				: 250 * 2 ** (attempt - 1) + Math.floor(Math.random() * 100);
		await response.text();
		await sleep(Math.min(delay, 10_000));
	}
	return response;
}

async function requestJson(url, init, options) {
	let response;
	try {
		response = await fetchWithRetry(url, init, { retry: !options["no-retry"] });
	} catch (error) {
		fail(`Could not reach ${url.origin}: ${error.message}`, {
			code: "network",
			exitCode: EXIT_CODES.network,
			hint: "Check connectivity and run repzo doctor.",
			retryable: true,
		});
	}
	const raw = await response.text();
	let result = null;
	if (raw) {
		try {
			result = JSON.parse(raw);
		} catch {
			result = { text: raw };
		}
	}
	if (!response.ok) failApiResponse(response.status, result);
	const output = result ?? { ok: true, status: response.status };
	if (output && typeof output === "object") {
		const etag = response.headers.get("etag");
		if (etag) RESPONSE_META.set(output, { etag: normalizeRecordEtag(etag) });
	}
	return output;
}

function failApiResponse(status, result) {
		const error =
			result && typeof result === "object" && result.error
				? result.error
				: null;
		const classification =
			status === 401
				? ["auth", EXIT_CODES.auth]
				: status === 403
					? ["forbidden", EXIT_CODES.forbidden]
					: status === 404
						? ["not_found", EXIT_CODES.not_found]
						: status === 429
							? ["rate_limit", EXIT_CODES.rate_limit]
							: ["api", EXIT_CODES.api];
		const hint =
			status === 401
				? "Run repzo auth login and verify the active profile."
				: status === 403
					? "Review the profile's scopes and the user's current workspace permissions."
					: status === 404
						? "Verify the record ID and workspace."
						: status === 412
							? "Fetch the record again and use its new meta.etag only after reviewing the changes."
						: status === 422
							? "Inspect error.details and the resource metadata before retrying."
							: status === 429
								? "Wait for the retry window or reduce request frequency."
								: status >= 500
									? "Retry later or run repzo doctor if the problem persists."
									: "Review the API error and request payload.";
		fail(error?.message || `API request failed with HTTP ${status}.`, {
			code: classification[0],
			exitCode: classification[1],
			hint,
			retryable: status === 429 || status >= 500,
			status,
			details: error?.details ?? (error ? { code: error.code } : result),
		});
}

// Repzo record validators hash id + updatedAt; proxy compression may add W/
// without changing that version. Keep the quoted digest intact.
function normalizeRecordEtag(etag) {
	return etag.trim().replace(/^W\//, "");
}

async function runApi(method, path, body, options, pagination, mutation) {
	const mutating = mutation ?? !["GET", "HEAD", "OPTIONS"].includes(method);
	const profile = await resolveProfile(options, { mutating });
	const publicDocs = path === "/openapi.json";
	const url = new URL(
		`${profile.apiRoot}${path.startsWith("/") ? path : `/${path}`}`,
	);
	for (const item of options.query) {
		const split = item.indexOf("=");
		if (split < 1) fail(`Invalid --query value: ${item}. Use key=value.`);
		url.searchParams.append(item.slice(0, split), item.slice(split + 1));
	}
	for (const name of ["page", "limit", "cursor", "q"])
		if (options[name] !== undefined)
			url.searchParams.set(name, String(options[name]));
	const ifMatch = options["if-match"]?.split(",").map(normalizeRecordEtag).join(", ");
	if (options["idempotency-key"] && !/^[A-Za-z0-9._:-]{1,255}$/.test(options["idempotency-key"]))
		fail("--idempotency-key must be 1-255 characters using letters, numbers, '.', '_', ':', or '-'.");
	if (mutating && options["dry-run"]) {
		json(
			{
				dryRun: true,
				profile: profile.profile,
				method,
				url: url.toString(),
				body,
				...(options["idempotency-key"] ? { idempotencyKey: options["idempotency-key"] } : {}),
				...(ifMatch ? { ifMatch } : {}),
			},
			options.compact,
		);
		return;
	}
	if (!publicDocs && !profile.token)
		fail(
			`No API token for profile '${profile.profile}'. Run repzo auth login --profile ${profile.profile} or set REPZO_TOKEN.`,
			{
				code: "auth",
				exitCode: EXIT_CODES.auth,
				hint: `Run repzo auth login --profile ${profile.profile}.`,
			},
		);
	if (
		profile.token &&
		!profile.token.startsWith("foxa-") &&
		!profile.token.startsWith("foxu-")
	)
		fail(
			"API token must be a foxa-* Developer API key or foxu-* user access token.",
			{
				code: "auth",
				exitCode: EXIT_CODES.auth,
				hint: "Run repzo auth login.",
			},
		);
	if (mutating && !options.yes)
		fail(
			`Refusing ${method} without --yes. Use --dry-run to inspect the request first.`,
		);
	const init = {
		method,
			headers: {
			Accept: "application/json",
			...(profile.token ? { Authorization: `Bearer ${profile.token}` } : {}),
			...(body !== undefined ? { "Content-Type": "application/json" } : {}),
			...(mutating && options["idempotency-key"] ? { "Idempotency-Key": options["idempotency-key"] } : {}),
			...(mutating && ifMatch ? { "If-Match": ifMatch } : {}),
		},
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
	};
	if (!options.all || method !== "GET" || !pagination) {
		json(await requestJson(url, init, options), options.compact);
		return;
	}
	const data = [];
	let page = Number(url.searchParams.get("page") || 1);
	let cursor = url.searchParams.get("cursor");
	for (let guard = 0; guard < 10_000; guard += 1) {
		if (pagination === "offset") url.searchParams.set("page", String(page));
		else if (cursor) url.searchParams.set("cursor", cursor);
		else url.searchParams.delete("cursor");
		const result = await requestJson(url, init, options);
		if (!result || !Array.isArray(result.data))
			fail("Cannot auto-paginate: response does not contain a data array.");
		data.push(...result.data);
		if (pagination === "offset") {
			if (!result.meta?.hasNextPage) {
				json(
					{
						data,
						meta: {
							...result.meta,
							page: 1,
							total: result.meta?.total ?? data.length,
							fetched: data.length,
						},
					},
					options.compact,
				);
				return;
			}
			page += 1;
		} else {
			cursor = result.meta?.nextCursor;
			if (!result.meta?.hasMore || !cursor) {
				json(
					{
						data,
						meta: {
							...result.meta,
							nextCursor: null,
							hasMore: false,
							fetched: data.length,
						},
					},
					options.compact,
				);
				return;
			}
		}
	}
	fail("Auto-pagination stopped after 10,000 pages.");
}

function uploadMimeType(path) {
	const extension = extname(path).toLowerCase();
	if (extension === ".csv") return "text/csv";
	if (extension === ".xlsx")
		return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
	if (extension === ".xls") return "application/vnd.ms-excel";
	if (extension === ".pdf") return "application/pdf";
	if (extension === ".txt") return "text/plain";
	if (extension === ".doc") return "application/msword";
	if (extension === ".docx")
		return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
	if (extension === ".jpg" || extension === ".jpeg") return "image/jpeg";
	if (extension === ".png") return "image/png";
	if (extension === ".gif") return "image/gif";
	if (extension === ".webp") return "image/webp";
	return "application/octet-stream";
}

// Above this the API's multipart limit applies, so the bytes go straight to storage.
const MULTIPART_UPLOAD_MAX_BYTES = 25 * 1024 * 1024;

function uploadCredential(profile, options) {
	if (!profile.token) fail(`No API token for profile '${profile.profile}'. Run repzo auth login --profile ${profile.profile} or set REPZO_TOKEN.`, { code: "auth", exitCode: EXIT_CODES.auth });
	if (!profile.token.startsWith("foxa-") && !profile.token.startsWith("foxu-")) fail("API token must be a foxa-* Developer API key or foxu-* user access token.", { code: "auth", exitCode: EXIT_CODES.auth });
	if (!options.yes) fail("Refusing file upload without --yes. Use --dry-run to inspect the request first.");
}

function appendQuery(url, options) {
	for (const item of options.query) {
		const split = item.indexOf("=");
		if (split < 1) fail(`Invalid --query value: ${item}. Use key=value.`);
		url.searchParams.append(item.slice(0, split), item.slice(split + 1));
	}
}

async function runDirectUpload(directPath, filePath, info, options) {
	const profile = await resolveProfile(options, { mutating: true });
	if (options["idempotency-key"] && !/^[A-Za-z0-9._:-]{1,255}$/.test(options["idempotency-key"]))
		fail("--idempotency-key must be 1-255 characters using letters, numbers, '.', '_', ':', or '-'.");
	const query = new URL(`${profile.apiRoot}${directPath}`);
	appendQuery(query, options);
	const parentId = query.searchParams.get("parentId") || undefined;
	for (const key of query.searchParams.keys())
		if (key !== "parentId") fail(`Unknown --query key for this upload: ${key}.`);
	const url = new URL(`${profile.apiRoot}${directPath}`);
	const type = uploadMimeType(filePath);
	const start = { fileName: basename(filePath), contentType: type, size: info.size, ...(parentId ? { parentId } : {}) };
	if (options["dry-run"]) {
		json({ dryRun: true, profile: profile.profile, method: "POST", url: url.toString(), directUpload: true, file: { path: resolve(filePath), name: start.fileName, size: info.size, type }, ...(parentId ? { parentId } : {}) }, options.compact);
		return;
	}
	uploadCredential(profile, options);
	const headers = { Accept: "application/json", Authorization: `Bearer ${profile.token}`, "Content-Type": "application/json" };
	const target = (await requestJson(url, { method: "POST", headers, body: JSON.stringify(start) }, options)).data;
	let put;
	try {
		put = await fetch(target.uploadUrl, {
			method: "PUT",
			headers: { ...target.headers, "Content-Length": String(info.size) },
			body: Readable.toWeb(createReadStream(filePath)),
			duplex: "half",
		});
	} catch (error) {
		fail(`Could not upload the file to storage: ${error.message}`, { code: "network", exitCode: EXIT_CODES.network, retryable: true });
	}
	if (!put.ok) fail(`Storage refused the upload (HTTP ${put.status}).`, { code: "api", exitCode: EXIT_CODES.api, status: put.status, retryable: put.status >= 500 });
	json(await requestJson(new URL(`${url}/complete`), {
		method: "POST",
		headers: { ...headers, ...(options["idempotency-key"] ? { "Idempotency-Key": options["idempotency-key"] } : {}) },
		body: JSON.stringify({ uploadToken: target.uploadToken, ...(parentId ? { parentId } : {}) }),
	}, options), options.compact);
}

function downloadName(contentDisposition) {
	const encoded = /filename\*=UTF-8''([^;]+)/i.exec(contentDisposition || "")?.[1];
	let name = "";
	try {
		name = encoded ? decodeURIComponent(encoded) : "";
	} catch {
		name = "";
	}
	// The name comes from the server: never let it pick a folder.
	name = basename(name.replaceAll("\\", "/")).replaceAll("\0", "");
	return name && name !== "." && name !== ".." ? name : "download";
}

async function runFileDownload(path, options) {
	const profile = await resolveProfile(options);
	const url = new URL(`${profile.apiRoot}${path}`);
	if (options["dry-run"]) {
		json({ dryRun: true, profile: profile.profile, method: "GET", url: url.toString(), ...(options.output ? { output: resolve(options.output) } : {}) }, options.compact);
		return;
	}
	if (!profile.token) fail(`No API token for profile '${profile.profile}'. Run repzo auth login --profile ${profile.profile} or set REPZO_TOKEN.`, { code: "auth", exitCode: EXIT_CODES.auth });
	let response;
	try {
		response = await fetchWithRetry(url, { method: "GET", headers: { Authorization: `Bearer ${profile.token}` } }, { retry: !options["no-retry"] });
	} catch (error) {
		fail(`Could not reach ${url.origin}: ${error.message}`, { code: "network", exitCode: EXIT_CODES.network, retryable: true });
	}
	if (!response.ok) {
		const raw = await response.text();
		let result = null;
		try {
			result = raw ? JSON.parse(raw) : null;
		} catch {
			result = { text: raw };
		}
		failApiResponse(response.status, result);
	}
	const name = downloadName(response.headers.get("content-disposition"));
	const requested = options.output ? resolve(options.output) : resolve(name);
	const requestedInfo = await stat(requested).catch(() => null);
	const destination = requestedInfo?.isDirectory() ? join(requested, name) : requested;
	const existing = requestedInfo?.isDirectory() ? await stat(destination).catch(() => null) : requestedInfo;
	if (existing && !options.force) {
		await response.body?.cancel();
		fail(`${destination} already exists. Pass --force to replace it or --output to choose another path.`);
	}
	const temporary = `${destination}.${process.pid}.part`;
	const hash = crypto.createHash("sha256");
	let size = 0;
	try {
		await pipeline(
			Readable.fromWeb(response.body),
			async function* (source) {
				for await (const chunk of source) {
					hash.update(chunk);
					size += chunk.length;
					yield chunk;
				}
			},
			createWriteStream(temporary, { mode: 0o600 }),
		);
		const expected = Number(response.headers.get("content-length"));
		if (expected && expected !== size) fail(`The download stopped early: got ${size} of ${expected} bytes. Try again.`, { code: "network", exitCode: EXIT_CODES.network, retryable: true });
		await rename(temporary, destination);
	} catch (error) {
		await rm(temporary, { force: true });
		if (error instanceof CliFailure) throw error;
		fail(`Could not save the file: ${error.message}`);
	}
	json({ path: destination, name, size, type: response.headers.get("content-type"), sha256: hash.digest("hex") }, options.compact);
}

async function runFileUpload(path, filePath, options, directPath) {
	let info;
	try {
		info = await stat(filePath);
	} catch (error) {
		fail(`Could not read upload file: ${error.message}`, { hint: "Pass an existing supported file path." });
	}
	if (!info.isFile()) fail("Upload path must point to a regular file.");
	if (directPath && info.size > MULTIPART_UPLOAD_MAX_BYTES) {
		await runDirectUpload(directPath, filePath, info, options);
		return;
	}
	const contents = await readFile(filePath);
	const contentSha256 = crypto.createHash("sha256").update(contents).digest("hex");
	const profile = await resolveProfile(options, { mutating: true });
	if (options["idempotency-key"] && !/^[A-Za-z0-9._:-]{1,255}$/.test(options["idempotency-key"]))
		fail("--idempotency-key must be 1-255 characters using letters, numbers, '.', '_', ':', or '-'.");
	const url = new URL(`${profile.apiRoot}${path}`);
	appendQuery(url, options);
	if (options["dry-run"]) {
		json({ dryRun: true, profile: profile.profile, method: "POST", url: url.toString(), file: { path: resolve(filePath), name: basename(filePath), size: info.size, type: uploadMimeType(filePath), sha256: contentSha256 }, ...(options["idempotency-key"] ? { idempotencyKey: options["idempotency-key"] } : {}) }, options.compact);
		return;
	}
	uploadCredential(profile, options);
	const form = new FormData();
	form.append("file", new Blob([contents], { type: uploadMimeType(filePath) }), basename(filePath));
	json(await requestJson(url, { method: "POST", headers: { Accept: "application/json", Authorization: `Bearer ${profile.token}`, "X-Content-SHA256": contentSha256, ...(options["idempotency-key"] ? { "Idempotency-Key": options["idempotency-key"] } : {}) }, body: form }, options), options.compact);
}

async function skillInstallationChecks() {
	const checks = [];
	const currentVersion = await packageVersion();
	for (const [index, skillName] of SKILL_NAMES.entries()) {
		const canonical = sharedSkillDirectory(skillName);
		const canonicalVersion = await installedSkillVersion(canonical);
		const canonicalValid = (await isRepzoSkill(canonical, skillName)) && canonicalVersion === currentVersion;
		checks.push({
			name: index === 0 ? "Agent skill (shared)" : `Agent skill (${skillName} shared)`,
			ok: canonicalValid,
			detail: canonicalValid ? `${canonical} (${currentVersion})` : canonicalVersion
				? `${canonical} has version ${canonicalVersion}; CLI has ${currentVersion}` : `${canonical} is not installed`,
			...(canonicalValid ? {} : { hint: "Run repzo setup agents." }),
		});
	}

	const detected = await detectAgentTargets();
	for (const target of Object.keys(AGENT_TARGETS)) {
		for (const [index, skillName] of SKILL_NAMES.entries()) {
			const destination = agentSkillDirectory(target, skillName);
			const info = await pathInfo(destination);
			if (!detected.includes(target) && !info) continue;
			const version = await installedSkillVersion(destination);
			const valid = (await isRepzoSkill(destination, skillName)) && version === currentVersion;
			let mode = "missing";
			if (info?.isSymbolicLink()) mode = "linked";
			else if (info) mode = "copied";
			checks.push({
				name: index === 0 ? `Agent skill (${target})` : `Agent skill (${skillName} ${target})`,
				ok: valid,
				detail: valid ? `${destination} (${mode}, ${currentVersion})` : `${destination} is ${mode}${version ? ` at version ${version}` : ""}`,
				...(valid ? {} : { hint: `Run repzo setup ${target}.` }),
			});
		}
	}
	if (SKILL_REFRESH_RESULT?.error)
		checks.push({
			name: "Agent skill refresh",
			ok: false,
			detail: SKILL_REFRESH_RESULT.error,
			hint: "Run repzo setup agents to repair the installed skill.",
		});
	return checks;
}

async function doctor(options) {
	const profile = await resolveProfile(options);
	const checks = [];
	checks.push({
		name: "Runtime",
		ok: STANDALONE_BUILD || Number(process.versions.node.split(".")[0]) >= 20,
		detail: STANDALONE_BUILD
			? `standalone ${process.platform}/${process.arch}`
			: `Node.js ${process.version}`,
	});
	checks.push(...(await skillInstallationChecks()));
	checks.push({ name: "Profile", ok: true, detail: profile.profile });
	checks.push({
		name: "Credential",
		ok: Boolean(profile.token),
		detail: profile.token ? "configured (redacted)" : "missing",
	});
	checks.push({
		name: "API URL",
		ok: /^https?:\/\//.test(profile.apiRoot),
		detail: profile.apiRoot,
	});
	try {
		const response = await fetchWithRetry(
			`${profile.apiRoot}/openapi.json`,
			{ headers: { Accept: "application/json" } },
			{ retry: !options["no-retry"] },
		);
		checks.push({
			name: "API discovery",
			ok: response.ok,
			detail: `HTTP ${response.status}`,
		});
		await response.text();
	} catch (error) {
		checks.push({ name: "API discovery", ok: false, detail: error.message });
	}
	if (profile.token) {
		try {
			const response = await fetchWithRetry(
				`${profile.apiRoot}/metadata/countries`,
				{
					headers: {
						Accept: "application/json",
						Authorization: `Bearer ${profile.token}`,
					},
				},
				{ retry: !options["no-retry"] },
			);
			checks.push({
				name: "API authentication",
				ok: response.ok,
				detail: `HTTP ${response.status}`,
			});
			await response.text();
		} catch (error) {
			checks.push({
				name: "API authentication",
				ok: false,
				detail: error.message,
			});
		}
	}
	const healthy = checks.every((check) => check.ok);
	json({ healthy, checks }, options.compact, {
		ok: healthy,
		summary: `${checks.filter((check) => check.ok).length}/${checks.length} checks passed`,
	});
	if (!healthy) process.exitCode = EXIT_CODES.api;
}

function releaseVersion(tagName) {
	if (typeof tagName !== "string" || !tagName.startsWith(RELEASE_TAG_PREFIX))
		return null;
	const version = tagName.slice(RELEASE_TAG_PREFIX.length);
	return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)
		? version
		: null;
}

function standalonePlatform() {
	const os =
		process.platform === "darwin"
			? "darwin"
			: process.platform === "linux"
				? "linux"
				: process.platform === "win32"
					? "windows"
					: null;
	const arch =
		process.arch === "x64"
			? "x64"
			: process.arch === "arm64"
				? "arm64"
				: null;
	if (os === "windows" && arch === "arm64") return null;
	if (!os || !arch) return null;
	return `${os}_${arch}`;
}

function standaloneAssetName(version) {
	const platform = standalonePlatform();
	if (!platform) return null;
	return `repzo_${version}_${platform}${process.platform === "win32" ? ".exe" : ""}`;
}

async function latestStandaloneRelease() {
	const endpoint =
		process.env.REPZO_RELEASES_API_URL ||
		`https://api.github.com/repos/${RELEASE_REPOSITORY}/releases/latest`;
	const response = await fetchWithRetry(endpoint, {
		headers: {
			Accept: "application/vnd.github+json",
			"User-Agent": "repzo-cli",
			...(process.env.GITHUB_TOKEN
				? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }
				: {}),
		},
	});
	if (!response.ok)
		throw new Error(`Could not check Repzo CLI releases (HTTP ${response.status}).`);
	const payload = await response.json();
	const releases = Array.isArray(payload) ? payload : [payload];
	const release = releases.find(
		(entry) => !entry?.draft && releaseVersion(entry?.tag_name),
	);
	if (!release) throw new Error("No Repzo CLI release was found.");
	return { ...release, version: releaseVersion(release.tag_name) };
}

function releaseAsset(release, name) {
	return release.assets?.find((asset) => asset?.name === name) || null;
}

async function downloadReleaseAsset(asset, maxBytes = 200 * 1024 * 1024) {
	if (!asset?.browser_download_url)
		throw new Error(`Release asset ${asset?.name || "unknown"} has no download URL.`);
	const response = await fetchWithRetry(asset.browser_download_url, {
		headers: { Accept: "application/octet-stream" },
	});
	if (!response.ok)
		throw new Error(`Could not download ${asset.name} (HTTP ${response.status}).`);
	const declaredLength = Number(response.headers.get("content-length") || 0);
	if (declaredLength > maxBytes)
		throw new Error(`${asset.name} exceeds the maximum download size.`);
	const buffer = Buffer.from(await response.arrayBuffer());
	if (buffer.length > maxBytes)
		throw new Error(`${asset.name} exceeds the maximum download size.`);
	return buffer;
}

function expectedChecksum(checksums, assetName) {
	for (const line of checksums.split(/\r?\n/)) {
		const match = line.trim().match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
		if (match && match[2] === assetName) return match[1].toLowerCase();
	}
	return null;
}

async function verifyReleaseSignature(release, checksumsPath, bundlePath) {
	if (!(await binaryAvailable("cosign"))) return "checksum";
	await execFileAsync("cosign", [
		"verify-blob",
		"--bundle",
		bundlePath,
		"--certificate-identity",
		`https://github.com/${RELEASE_SIGNING_REPOSITORY}/.github/workflows/${RELEASE_SIGNING_WORKFLOW}@refs/tags/${RELEASE_SIGNING_TAG_PREFIX}${release.version}`,
		"--certificate-oidc-issuer",
		"https://token.actions.githubusercontent.com",
		checksumsPath,
	]);
	return "checksum+sigstore";
}

async function installStandaloneRelease(release, current) {
	const assetName = standaloneAssetName(release.version);
	if (!assetName)
		fail(`No standalone Repzo build supports ${process.platform}/${process.arch}.`, {
			code: "upgrade_required",
		});
	const binaryAsset = releaseAsset(release, assetName);
	const checksumsAsset = releaseAsset(release, "checksums.txt");
	const bundleAsset = releaseAsset(release, "checksums.txt.bundle");
	if (!binaryAsset || !checksumsAsset)
		throw new Error(`Release ${release.tag_name} is missing required assets.`);

	const target = await realpath(process.execPath).catch(() => resolve(process.execPath));
	const homeRelative = relative(homedir(), target);
	if (
		!homeRelative ||
		homeRelative === ".." ||
		homeRelative.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ||
		isAbsolute(homeRelative)
	)
		fail("The standalone executable is outside your home directory.", {
			code: "upgrade_required",
			hint: "Upgrade it with the package manager that installed it.",
		});

	const [binary, checksumsBuffer] = await Promise.all([
		downloadReleaseAsset(binaryAsset),
		downloadReleaseAsset(checksumsAsset, 1024 * 1024),
	]);
	const checksums = checksumsBuffer.toString("utf8");
	const expected = expectedChecksum(checksums, assetName);
	const actual = crypto.createHash("sha256").update(binary).digest("hex");
	if (!expected || expected !== actual)
		throw new Error(`Checksum verification failed for ${assetName}.`);

	const directory = dirname(target);
	const executableSuffix = process.platform === "win32" ? ".exe" : "";
	const staged = join(
		directory,
		`.repzo-upgrade-${process.pid}${executableSuffix}`,
	);
	const backup = join(
		directory,
		`.repzo-backup-${process.pid}${executableSuffix}`,
	);
	const checksumsPath = join(directory, `.repzo-checksums-${process.pid}.txt`);
	const bundlePath = join(directory, `.repzo-checksums-${process.pid}.bundle`);
	let verification = "checksum";
	try {
		await writeFile(staged, binary, { mode: 0o755 });
		await chmod(staged, 0o755);
		const probe = await execFileAsync(staged, ["--version"], {
			env: { ...process.env, REPZO_DISABLE_SKILL_REFRESH: "1" },
		});
		if (probe.stdout.trim() !== release.version)
			throw new Error(
				`Downloaded executable reports ${probe.stdout.trim() || "no version"}.`,
			);
		if (bundleAsset) {
			await writeFile(checksumsPath, checksumsBuffer);
			await writeFile(
				bundlePath,
				await downloadReleaseAsset(bundleAsset, 1024 * 1024),
			);
			verification = await verifyReleaseSignature(
				release,
				checksumsPath,
				bundlePath,
			);
		}
		await rename(target, backup);
		try {
			await rename(staged, target);
			const installed = await execFileAsync(target, ["--version"], {
				env: { ...process.env, REPZO_DISABLE_SKILL_REFRESH: "1" },
			});
			if (installed.stdout.trim() !== release.version)
				throw new Error("The installed executable failed its version check.");
			try {
				await rm(backup, { force: true });
			} catch (error) {
				if (process.platform !== "win32") throw error;
				await rename(
					backup,
					join(
						directory,
						`.repzo-upgrade-reap-${Date.now()}-${process.pid}.exe`,
					),
				);
			}
		} catch (error) {
			await rm(target, { force: true });
			await rename(backup, target);
			throw error;
		}
	} finally {
		await Promise.all([
			rm(staged, { force: true }),
			rm(checksumsPath, { force: true }),
			rm(bundlePath, { force: true }),
		]);
	}
	return {
		previousVersion: current,
		installed: release.version,
		method: "standalone",
		verification,
		skills: "Installed skills refresh on the next repzo command.",
	};
}

async function cleanupStandaloneUpgradeSidecars() {
	if (!STANDALONE_BUILD) return;
	const target = await realpath(process.execPath).catch(() =>
		resolve(process.execPath),
	);
	const directory = dirname(target);
	let names = [];
	try {
		names = await readdir(directory);
	} catch {
		return;
	}
	await Promise.all(
		names
			.filter((name) => name.startsWith(".repzo-upgrade-reap-"))
			.map((name) => rm(join(directory, name), { force: true }).catch(() => {})),
	);
}

async function upgrade(options) {
	const current = await packageVersion();
	if (!STANDALONE_BUILD) {
		json({
			current,
			status: "development",
			upgradeApplicable: false,
			installCommand:
				"curl -fsSL https://raw.githubusercontent.com/Repzo/repzo-cli/main/scripts/install-repzo-cli.sh | bash",
		});
		return;
	}
	const release = await latestStandaloneRelease();
	const latest = release.version;
	if (!options.yes) {
		json({
			current,
			latest,
			updateAvailable: Boolean(latest && latest !== current),
			method: "standalone",
			command: "repzo upgrade --yes",
		});
		return;
	}
	if (latest === current) {
		json({ current, installed: current, updateAvailable: false });
		return;
	}
	json(await installStandaloneRelease(release, current));
}

async function main() {
	await cleanupStandaloneUpgradeSidecars();
	const { positionals, options } = parseArgs(process.argv.slice(2));
	OUTPUT_OPTIONS = { ...OUTPUT_OPTIONS, ...options };
	OUTPUT_POSITIONALS = positionals;
	if (options.quiet && options.json)
		fail("--quiet and --json cannot be used together.", {
			hint: "Use --quiet for raw data or --json for the full response envelope.",
		});
	const first = positionals[0];
	if (first !== "setup") {
		try {
			SKILL_REFRESH_RESULT = await refreshInstalledSkillsIfNeeded();
		} catch (error) {
			SKILL_REFRESH_RESULT = { error: error.message };
		}
	}
	if (options.version) {
		process.stdout.write(`${await packageVersion()}\n`);
		return;
	}
	if (options.agent && options.help) {
		json(
			{
				version: await packageVersion(),
				prefix: positionals,
				commands: catalog(positionals),
				globalFlags: GLOBAL_FLAGS,
				exitCodes: EXIT_CODE_HELP,
				output: {
					success: "raw data in --agent mode",
					error: {
						ok: false,
						error: { code: "string", message: "string", retryable: "boolean" },
					},
				},
			},
			options.compact,
		);
		return;
	}
	if (options.help || !first) {
		process.stdout.write(`${HELP}\n`);
		return;
	}
	if (first === "commands") {
		json(
			{
				version: await packageVersion(),
				commands: catalog(),
				globalFlags: GLOBAL_FLAGS,
				exitCodes: EXIT_CODE_HELP,
			},
			options.compact,
		);
		return;
	}
	if (first === "auth") {
		await handleAuth(positionals, options);
		return;
	}
	if (first === "profiles") {
		await handleProfiles(positionals, options);
		return;
	}
	if (first === "setup") {
		await handleSetup(positionals[1], options);
		return;
	}
	if (first === "completion") {
		process.stdout.write(`${completion(positionals[1])}\n`);
		return;
	}
	if (first === "doctor") {
		await doctor(options);
		return;
	}
	if (first === "upgrade") {
		await upgrade(options);
		return;
	}
	if (first === "openapi") {
		await runApi("GET", "/openapi.json", undefined, options);
		return;
	}
	if (first === "request") {
		if (positionals.length < 3) fail("Usage: repzo request <method> <path>");
		const method = positionals[1].toUpperCase();
		const body = await readBody(options.data);
		if (
			!["GET", "HEAD", "OPTIONS", "DELETE"].includes(method) &&
			body === undefined
		)
			fail(`${method} requires --data JSON, @file, or @-.`);
		await runApi(
			method,
			positionals[2],
			body,
			options,
			method === "GET" ? "offset" : undefined,
		);
		return;
	}

	// Backward-compatible generic verbs: repzo list contacts, repzo get contacts ID, etc.
	if (["list", "get", "create", "update", "delete"].includes(first)) {
		const [verb, resource, id] = positionals;
		if (!resource)
			fail(
				`Usage: repzo ${verb} <resource>${["get", "update", "delete"].includes(verb) ? " <id>" : ""}`,
			);
		const method = {
			list: "GET",
			get: "GET",
			create: "POST",
			update: "PATCH",
			delete: "DELETE",
		}[verb];
		const path = `/${resource}${id ? `/${encodeURIComponent(id)}` : ""}`;
		const domainItem = COMMANDS.find(
			(item) =>
				item.tokens.length === 2 &&
				item.tokens[0] === resource &&
				item.tokens[1] === verb,
		);
		OUTPUT_CONTEXT = domainItem
			? { item: domainItem, args: id ? { id } : {} }
			: null;
		const body = await readBody(options.data);
		if (["POST", "PATCH"].includes(method) && body === undefined)
			fail(`${method} requires --data JSON, @file, or @-.`);
		await runApi(
			method,
			path,
			body,
			options,
			verb === "list" ? "offset" : undefined,
		);
		return;
	}

	const matches = COMMANDS.filter((item) =>
		item.tokens.every((token, index) => positionals[index] === token),
	);
	const selected = matches.sort((a, b) => b.tokens.length - a.tokens.length)[0];
	if (!selected) {
		const candidates = catalog([first]);
		if (candidates.length)
			fail(
				`Incomplete or unknown command. Try: ${candidates
					.slice(0, 8)
					.map((item) => item.command)
					.join(", ")}`,
			);
		fail(
			`Unknown command: ${first}. Run repzo --help or repzo commands --json.`,
		);
	}
	const values = positionals.slice(selected.tokens.length);
	// Hidden backward-compatible aliases run (and render breadcrumbs as) their canonical command.
	const target = selected.aliasOf
		? COMMANDS.find((item) => item.tokens.join(" ") === selected.aliasOf.join(" "))
		: selected;
	const expected = selected.args || [];
	if (values.length < expected.length)
		fail(`Usage: ${publicCommand(target).usage}`);
	let path = selected.path;
	const commandArgs = {};
	expected.forEach((name, index) => {
		commandArgs[name] = values[index];
		path = path.replace(`{${name}}`, encodeURIComponent(values[index]));
	});
	OUTPUT_CONTEXT = { item: target, args: commandArgs };
	if (selected.file) {
		if (options.data !== undefined) fail("File upload commands take a file path argument, not --data.");
		await runFileUpload(path, values[selected.fileArg ?? 0], options, selected.directUpload);
		return;
	}
	if (selected.download) {
		await runFileDownload(path, options);
		return;
	}
	const read = await readBody(options.data);
	if (selected.body && read === undefined)
		fail(`${selected.method} requires --data JSON, @file, or @-.`);
	// Fields a command always sends (e.g. sendCategory for `send transactional`).
	const body = selected.bodyFields && read && typeof read === "object" && !Array.isArray(read)
		? { ...read, ...selected.bodyFields }
		: read;
	await runApi(selected.method, path, body, options, selected.pagination, selected.mutation);
}

try {
	await main();
} catch (reason) {
	if (reason?.code === "EPIPE") {
		process.exitCode = 0;
	} else {
		const failure =
			reason instanceof CliFailure
				? reason
				: new CliFailure(
						{
							ok: false,
							error: {
								code: "api",
								message:
									reason instanceof Error
										? reason.message
										: "Unexpected CLI failure.",
								hint: "Run repzo doctor and retry. Report the failure if it persists.",
								retryable: false,
							},
						},
						EXIT_CODES.api,
					);
		writeJson(
			process.stderr,
			OUTPUT_TARGET ? { ...failure.payload, target: OUTPUT_TARGET } : failure.payload,
		);
		process.exitCode = failure.exitCode;
	}
}
