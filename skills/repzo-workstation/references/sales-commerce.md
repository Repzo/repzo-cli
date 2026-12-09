# Sales and commerce

Use this reference for products, pipelines and stages, price offers, carts, orders, invoices, and line items.

## Resolve catalog and pipeline IDs

Never guess product, pipeline, stage, account, contact, or owner IDs. Resolve them through list/get calls or metadata.

```bash
repzo products list --query 'name=Implementation' --limit 20
repzo pipelines list --limit 100
repzo pipelines stages list PIPELINE_ID
repzo metadata users
```

## Pipeline stages

List stages before creating, editing, or deleting one. Deleting a stage can require `reassignToStageId`; determine the destination from the user rather than choosing it.

```bash
repzo pipelines stages create PIPELINE_ID --data @stage.json --dry-run
repzo pipelines stages update PIPELINE_ID STAGE_ID --data @stage-change.json --dry-run
repzo pipelines stages delete PIPELINE_ID STAGE_ID --query 'reassignToStageId=OTHER_STAGE_ID' --dry-run
```

Moving a deal is a deal update, not a pipeline-stage update:

```bash
repzo deals get DEAL_ID
repzo deals update DEAL_ID --data '{"pipelineId":"PIPELINE_ID","stageId":"STAGE_ID"}' --dry-run
```

## Documents and line items

Read the parent document and referenced product before changing commercial records. Keep money, currency, quantity, tax, and discount values exactly as supplied by the user or returned by the public schema.

```bash
repzo price-offers get PRICE_OFFER_ID
repzo carts get CART_ID
repzo invoices get INVOICE_ID
repzo orders get ORDER_ID
repzo line-items list --query 'invoiceId=INVOICE_ID' --limit 100
```

Use `repzo openapi --quiet` or focused agent help to confirm the strict body schema before creating a cart, order, invoice, price offer, or line item. Do not infer required commercial terms.

Price-offer item replacement is a replace-all operation. Read the current items, retain every intended line, and preview the complete body. The server recalculates totals and commits the items plus header totals atomically.

```bash
repzo price-offers items list PRICE_OFFER_ID
repzo price-offers items replace PRICE_OFFER_ID --data @offer-items.json --dry-run
repzo price-offers items replace PRICE_OFFER_ID --data @offer-items.json --yes --idempotency-key offer-PRICE_OFFER_ID-items-v2
```

Never send only one changed line unless the intended result is to remove all other lines.

## Moving history in from another system

Bring past sales over so reports match the old system: contacts first, then products, then orders, then invoices (linked to their orders), then payments.

- **Contacts** keep the old system's ID in `externalId` (unique in the workspace; 409 when another contact has it).
- **Orders** take their lines in `items` (`productId`, `unitId`, `name`, `quantity`, `unitPrice`, `discountPercentage`, `discountAmount`, `taxRate` or `taxRateId`); totals are calculated from the lines, `orderDiscount` and `shippingCost`. `processedAt` is the order date lists and reports show. Keep the old number in `name` ("SO-1041"). Send `historical: true` so the order runs no workflows, emails no one (also when its invoice is paid later), earns no points and holds no stock. Closed → `isClosed: true` with `closedAt` and `fulfillmentStatus: "fulfilled"`; canceled → `isCanceled: true` with `cancellationReason`.
- **Invoices** keep their number in `invoiceNumber` (409 when another invoice has it; a number in the workspace's own format moves the numbering past it), the old ID in `externalId`, past `issueDate`/`dueDate`, and the order they bill in `orderId` (the order is then paid through the invoice and never billed again).
- **Payments**: `repzo invoices payments create INVOICE_ID --data '{"amount":18,"paymentMethod":"cash","paymentDate":"2025-03-16T00:00:00Z"}' --dry-run` with the past `paymentDate`; a payment above the amount due is refused.

```bash
repzo orders create --data '{"name":"SO-1041","contactId":"CONTACT_ID","currencyCode":"JOD","processedAt":"2025-03-14T09:00:00Z","historical":true,"isClosed":true,"fulfillmentStatus":"fulfilled","items":[{"productId":"PRODUCT_ID","name":"Red roses","quantity":12,"unitPrice":"1.500"}]}' --dry-run
repzo invoices create --data '{"invoiceNumber":"INV-000002","externalId":"2881619000000078026","orderId":"ORDER_ID","contactId":"CONTACT_ID","issueDate":"2025-03-15T00:00:00Z","items":[{"productId":"PRODUCT_ID","productName":"Red roses","quantity":12,"unitPrice":"1.500"}]}' --dry-run
```

Import one record per call and keep a log of old ID → new ID, so a rerun can skip what already came in (`--query 'q=INV-000002'` on invoices, `externalId` on contacts).

For the ledger side of sales and purchases (journal entries, bills, payments, credit notes, reports), read [accounting.md](accounting.md).

Invoice opening and voiding are guarded workflows, not ordinary status patches. Opening validates required tax data and may schedule fiscal submission; voiding performs the configured reversal work.

```bash
repzo invoices get INVOICE_ID
repzo invoices open INVOICE_ID --dry-run
repzo invoices void INVOICE_ID --dry-run
```

Never write `status` directly when the user means open or void. Execute the workflow command once with a stable idempotency key, then re-read the invoice.

## Mutation sequence

1. Read the parent and related records.
2. Resolve all workspace IDs.
3. Prepare the smallest strict JSON body.
4. Run the exact command with `--dry-run`.
5. Repeat with `--yes` after authorization.
6. Re-read the parent and affected child records.

Deleting products, stages, documents, or line items can affect downstream records. Require explicit target authorization and surface any API conflict instead of attempting cascading internal operations.
