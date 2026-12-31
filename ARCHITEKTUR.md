# Architecture – ESUS IT Offer Generator 2.2.1

## Baseline and integration boundaries

This integration combines the reviewed fork state (`00542c0`, application 1.8.0)
with the author's 2.0.0 master (`ad4742ef0b1921b6ea31c055705d62640e682c46`).
The integration branch is `codex/integrate-upstream-2.0`. The release version is 2.1.0, combining upstream 2.0.0 with the reviewed German
document and e-invoicing extensions.

The author's new sidebar, offer editor, IAI-ID product search, PM reports, charts,
settings and classic/modern offer templates are imported directly from upstream.
German document layouts and the invoice backend remain unchanged from the reviewed
fork. Small integration adapters connect those features to the new interface.

`tests/parity.test.cjs` compares 5,776 upstream files against the pinned 2.0.0
commit, accounting explicitly for German/invoice hooks. Another test compares
reviewed German templates and invoice backend files against the fork commit.
These checks protect source boundaries; they do not guarantee every possible
workflow or replace review of real invoice data.

## Electron, user interface and storage

- `main.js`: existing application, IdoSell requests, settings and PDF printing.
- `preload.js`: IPC interfaces between the renderer and main process.
- `renderer/app/ui/iaiOrders.js`: order selection, document preview, editable
  document metadata, language selection and handoff to the e-invoicing workspace.
- `renderer/app/invoices.js`: Polish e-invoicing interface for PDF and order
  imports, review, corrections, validation and export. Other application areas
  remain mounted when switching modules.
- `invoice-ipc.js`: file dialogs, private Python processes and protection against
  losing unsaved invoice changes when closing the application.

Additional document fields use the existing user settings under
`modulePrefs.iaiOrders.documentDrafts`; no separate database is introduced.
User settings, credentials, imported invoices and generated documents do not belong
in Git.

## Document layouts

`renderer/assets/document-design.json` defines shared colors, page dimensions,
address positioning and the German GmbH company profile. Inter Regular/Bold and
their OFL license are bundled in `renderer/assets/fonts`; no runtime font download
is required.

`renderer/app/config/documentDesign.js` exposes these values to JavaScript.
`offer-layout.js` renders German offers with jsPDF/AutoTable.
`document-layout.js` styles German IAI invoices, order confirmations and delivery
notes for the existing HTML-to-PDF flow. `invoice/pdf_layout.py` renders the German
visible ZUGFeRD invoice using ReportLab. These adapters follow the existing PDF
engines and share design data. Installer resources provide the same design and
font files to Python.

German documents use the GmbH profile. Existing company profiles for other
languages are retained. PL/EN/HU offers use the author's 2.0.0 classic/modern renderers without our previous
footer or shipping modifications. Foreign order document renderers and footer
helpers are copied directly from upstream as well.

German documents share blue accents, normal-weight address, metadata and item
text, and dark bold final totals. Quantities are centered and prices aligned
right; numeric column widths account for formatted values. Repeated table headers
and reserved footer space support multiple pages. The address area targets
standard DIN-long/C5 window envelopes. This is not a general DIN certification.

German offer shipping is a calculated line item. Alternative products remain excluded
from the main total. Delivery notes contain goods only, use a plain document title,
and show the IdoSell order number plus an optional customer purchase-order number.
Delivery dates and conditions are not repeated. Editable document fields supplement
missing API values.

Technical references and electronic endpoints remain in ZUGFeRD XML but are not
repeated in the German PDF. The buyer VAT ID appears directly with the address.
Recognized tracking numbers appear below an unambiguously identified shipping
line; remaining customer notes are displayed separately. Original notes remain
in XML. The visible payment caption uses “Kauf auf Rechnung” for the corresponding
“Handelskredit” payment case. PDF unit prices show two decimals, while XML unit
prices retain their precision.

## Product text by document language

`background/idosellProductTexts.js` uses existing API helpers for read-only calls
to `products/products/search`. It requests `lang_data`, passes the document language
through `productSearchingLangId`, and selects the corresponding entry from
`productDescriptionsLangData`. The lookup helper supports DE, PL, EN and HU; order-document integration requests
translations only for German. Other order documents retain upstream product names.

Requests accept up to 100 product IDs. A five-minute cache is scoped by shop,
language and product. Additional names are stored under `documentNames`; original
order names, identifiers and prices are preserved. Missing translations or API
errors fall back to the original name with a warning. Preview and export use the
same document language.

## Two sources, one e-invoicing workflow

`invoice/bridge.py` routes seller-profile, PDF-import, order-import, requirements,
validation and export actions. `invoice/model.py` remains the shared invoice model.
Monetary arithmetic uses Decimal, with decimal strings passed between processes.

1. PDF import: the existing importer reads digital IdoSell invoices. The original
   PDF remains available for comparison.
2. Order import: an action in the IAI order dialog opens the same invoice workspace.
   `invoice/order_import.py` maps billing details, items, order prices, language,
   currency and control totals. Replacing an existing draft requires confirmation.
   This source has no original PDF preview.

An order import creates a reviewable draft, not an issued invoice. Order and
invoice numbers stay separate. Invoice number, actual issue/delivery dates and
unverified payment details must be completed or confirmed. Customer purchase-order
references are not interpreted as Leitweg IDs. Fee tax rates are not guessed;
discount, rounding and total discrepancies produce notes rather than silent
balancing. Zero tax is not automatically treated as an intra-community supply.

Both sources use the existing checks and exporters. The existing scope for EUR,
German 19% VAT and reviewed intra-community supplies is not silently extended to
other tax cases.

## XML, PDF/A and official validation

The existing XRechnung exporter produces XML. `invoice/zugferd.py` generates CII XML
and a PDF/A-3 invoice with embedded XML. Supplier identifiers are serialized as a
single identifier; existing payment text can be included with the payment means.
Unit codes such as C62 are structured codes rather than visible product labels.

Validation uses pinned official XRechnung/CII resources and veraPDF for PDF/A.
`invoice/validation/manifest.json` and `.gitattributes` protect resource bytes.
Valid structure does not replace the user's confirmation of actual invoice data.

## Development, packaging and publishing

```powershell
npm.cmd ci
npm.cmd test
npm.cmd start
npm.cmd run dist -- --win nsis --x64 --publish never
```

`scripts/prepare-invoice.ps1`, invoked through existing npm lifecycle hooks,
prepares pinned private Python/Java runtimes and invoice resources. End users
install the Windows setup executable and do not need a Node/Python development
environment.

Release manifest version: 2.2.1. Existing dependency versions are retained. The automatic
update source in `package.json` still points to the original repository,
`musicshaggy/esus-offer-creator`. Pushing or merging the fork does not distribute
an installer or change an installed executable. A separate fork release/update
channel would require an explicit decision. Installer binaries belong in GitHub
release assets, not source commits.

## Integration behavior at language boundaries

`renderer/app/export/pdf.js` retains the upstream offer implementation, with its
entry function renamed locally. The public entry dispatches German to the reviewed
German renderer and all other languages to the upstream implementation. The
German wrapper supplies the buyer tax identifier directly; upstream customer
formatting remains unchanged.

For German offers, the upstream template picker and version-date toggle are
hidden: the reviewed layout already has its own actual offer date and no duplicate
version-date caption. Stored upstream options remain intact for PL/EN/HU.

The e-invoice navigation button is placed beside IAI in the new sidebar. Its
workspace reserves the sidebar width; navigation can leave the workspace without
discarding the invoice draft. The author's ERP layout code is not rewritten.

The upstream classic offer totals summarize goods and list shipping separately in
the conditions; the modern template includes shipping in its final amount. German
offers retain the reviewed shipping line and inclusive totals. These differences
are deliberate preservation of upstream behavior, not a common recalculation.

## Fork release packaging

The source `package.json` retains the original author's publishing configuration.
Fork binaries override only the build-time publishing target, so their bundled
`app-update.yml` points to `lucaabz/esus-offer-creator`. This avoids publishing to
upstream and keeps the source suitable for an upstream contribution.

To reproduce the fork installer in PowerShell after preparing dependencies:

```powershell
New-Item -ItemType Directory -Force runtime/setup | Out-Null
$forkBuild = (Get-Content package.json -Raw | ConvertFrom-Json).build
$forkBuild.publish = @(@{provider='github'; owner='lucaabz'; repo='esus-offer-creator'; releaseType='release'})
$forkBuild | ConvertTo-Json -Depth 30 | Set-Content -Encoding utf8 runtime/setup/fork-release-config.json
npm.cmd run dist -- --config runtime/setup/fork-release-config.json --win nsis --x64 --publish never
```

Use a pull request to merge the tested release branch into the fork's master.
Create the GitHub release as a draft at the exact merged commit, upload the setup
EXE, its blockmap, `latest.yml` and SHA256 checksums, then publish the completed
release. Binaries are release assets, not Git source files. Existing installations
that still use the original update target need the fork installer manually once.
The upstream pull request is submitted manually by the maintainer of this fork.

## PDF amount import fix (2026-11-30)

The repair branch starts at the author's and fork's shared 2.2.0 commit
`bebcfa06559464646fed57719d0ab3e992672948`. PDF monetary cells are matched as
complete German-formatted amounts, accepting ungrouped digits, dot-grouped
thousands or whitespace-grouped thousands (including non-breaking spaces).
Whitespace separators are removed only after the complete amount is validated.
Malformed or multiple amounts are rejected instead of importing a numeric suffix.
The shared Decimal model, tax/rounding checks, layouts and XML exporters are unchanged.

## Current local maintenance build (2.2.1, not published)

The grouped-thousands PDF parser repair remains in place. The former rounding
exception has been removed from the host, bridge, checks, exporters, translations
and exception-specific tests. Every export again uses the strict local and official
validators; there is no confirmation dialog or bypass flag.

German order documents use actual order unit prices multiplied by quantity with
decimal-string cent rounding. Catalog price fallbacks are not used in this path.
Product gross totals are reconciled with the order's product total before printing.
Shipping is a separate line in confirmations and ordinary invoices, included once
in net/tax/gross totals. Delivery notes contain goods only. With a single product
VAT rate, shipping net is suggested from the source gross amount. Both shipping
net and VAT remain reviewable document fields, persisted in the existing document
drafts; mixed or missing rates require confirmation through those fields. This
presentation calculation never changes the IdoSell order or the e-invoice draft.
The e-invoice importer completes domestic single-rate 19% ancillary fees from
their source gross amounts. Ambiguous, conflicting or unapproved taxation still
requires explicit review; missing fees are not assumed to be zero.

German shipping/billing country names are resolved locally using ISO region codes
and ICU names in German, Polish, English and Hungarian. Unrecognized names are
preserved, not silently deleted. Stored manual address overrides are retained.
Delivery notes use delivery data; billing VAT is no longer attached to them.
Buyer VAT is omitted from German offers/confirmations/delivery notes and appears
in the right-hand metadata of ordinary invoices and ZUGFeRD, while remaining in XML.
The original foreign offer/order renderers and official validator resources stay
unchanged. No release, commit, push or live shop modification is part of this build.

The IdoSell v7 schema exposes `orderDetails.payments.orderWorthCalculateType`.
For explicit `net` orders, both German order documents and e-invoice drafts round
position net (net unit price times quantity), then position VAT, then add them for
position gross. The source gross unit price is retained in the invoice draft for
review; its cent-rounded display is not multiplied to override a net-based total.
Gross and unspecified modes retain the existing source gross-unit arithmetic.
Calculated line sums must reconcile with IdoSell's order totals; discrepancies are
reported, never silently applied to the source order.

The manual PDF invoice importer also recognizes net-price tables with/without the
optional discount column. The position net value remains authoritative and its
effective unit net price is derived using Decimal. A net-price-only PDF does not
invent a source gross-unit value. Proformas now use the same PDF importer as reviewable new invoice drafts. Existing
final invoice numbers are preserved; proformas use the shared order-based number
proposal and require confirmation of the actual delivery date.
Net-based pricing still permits a cent difference between summed, rounded position
VAT and VAT on total net. The official XML rules now decide whether that difference
is acceptable; local preflight no longer demands exact equality for this formula.

## Official VAT-category rounding validation

Only the duplicate local equality check `round(total net * rate) == total VAT` was
removed. Position net/unit-price/quantity arithmetic, position net plus VAT equals
gross, summed position net/VAT, invoice net plus VAT equals gross, payment balance,
mandatory data and supported tax cases remain checked locally. Neither invoice
values nor imported source data are rewritten. There is no bypass flag, user
confirmation, arbitrary local tolerance or change to the pinned official resources.

Every application export still runs its complete official XSD/Schematron validation
before publishing XML or PDF. The official VAT-category rules and their implemented
tolerances decide acceptance of the header VAT calculation. ZUGFeRD also verifies
PDF/A-3b and the exact embedded XML. This concerns technical conformance; source
accuracy and transaction-specific tax treatment still require review.

References: https://docs.peppol.eu/poacc/billing/3.0/rules/ubl-tc434/BR-CO-17/
and https://docs.peppol.eu/poacc/billing/3.0/rules/ubl-tc434/BR-CO-15/.

## Unified German invoice metadata and proforma input

The shared `document-design.json` defines the approved prefix `RE-DE`. Both German
order PDFs and Python order/proforma imports propose `RE-DE-{orderSerialNumber}`.
The numeric IdoSell serial is used, never `orderId` (which can be a customer login).
There is no date component, annual reset, local counter or synchronization service.
This supports one final invoice per order within this shop's number series. It is
a proposal, not a central issuance registry: existing invoices must retain their
number; independently issuing or modifying invoices is not globally locked.
Partial/advance invoice types and their settlement remain separate future work.

New order/proforma drafts default the issue date to the current local date, which
must be confirmed when actually issuing the invoice. Existing final PDFs keep the
explicit issue date (or the previously reviewed legacy IdoSell date mapping).
Actual dispatch date is suggested as delivery date for shipped goods. A planned
shipment or order creation date is not substituted. Without a recognized delivery
date, PDF and API imports propose today's local date for the agreed workflow of
issuing invoices on the dispatch day. An import note requests confirmation;
existing source dates and manual edits are preserved. German invoice forms show this single
required delivery date and omit the extra service-period field. Invoice issue
date remains a separate required datum. Headings and filenames use the invoice
number, not the customer's login; old login-based German PDF defaults are replaced
while explicit real invoice numbers are preserved.

Order payment days produce a due-date suggestion from the issue date, including
zero days. Explicit proforma payment deadlines are preserved. Missing contract
terms remain for review. Payment method and settlement status are separate:
`prepaid` alone is not proof of receipt. An explicitly empty `prepaids` list means
zero recorded receipts. Only processed same-currency payment/advance entries
(including booked Orders API status `y`) count;
processed refunds are deducted, pending/cancelled entries, the Orders API's
unbooked status `n`, cancelled status `c`, and fees do not count as
receipts. Identical repeated payment IDs are deduplicated; conflicting IDs,
unknown statuses/currencies, missing data or overpayments require review. No
payment/confirmation/write API endpoint is called by invoice import.

For identifiable same-currency PayPal/Klarna payments, the Orders API's `payformName`
selects online payment code 68 and the provider caption. An explicit `Przelew`
selects bank transfer code 30, retaining the Vorkasse caption where applicable.
Trade credit alone describes payment terms and does not identify a transfer
method; the method remains reviewable. The broad `prepaid` order
type does not override this concrete method and does not prove receipt. Booked
order 56286 confirmed the `y` mapping via its PayPal payment event. Other unknown
statuses remain for review; status names on the separate Payments endpoint are
not treated as the Orders endpoint's settlement status.

Payment attempts with Orders status `c` are skipped, as verified against the
separate payment_cancel event. Payment retries never count twice just because
a cancelled attempt and its successful replacement have different IDs. All valid
booked partial payments are summed and booked repayments deducted; the newest
successful entry alone is not the balance. Klarna's PDF caption says processing
via Klarna rather than claiming the buyer has settled their separate Klarna debt.

German e-invoice PDFs display only the buyer's billing address; the additional
delivery-address line is omitted even for a different location. XML delivery
data are preserved. German invoice PDFs use the generic ESUS IT Team signature;
offers and other documents keep their personal signatures. Fully paid invoices omit the
PDF due-date label and show an already-paid payment caption. An open amount keeps
the due date in the payment line below the totals rather than in header metadata.
The source due-date value remains in the
editor/XML rather than silently deleting it. Issue and delivery dates remain
separate invoice data even when both refer to the same calendar day.

Exports validate before publishing the XML/PDF and return the full validation
result to the UI in memory. They no longer write adjacent `.validation.json`
files. XML/PDF checksums and PDF/A results remain part of the returned result;
existing protocol files are not deleted. Failed validation still blocks export.

The e-invoice editor displays and accepts dates as `DD.MM.YYYY` (Polish placeholder
`DD.MM.RRRR`), converting them to ISO `YYYY-MM-DD` at the UI boundary. Drafts,
validation and XML retain ISO values. Invalid input is rejected rather than
normalized into another calendar day. ISO input pasted into a field is also
accepted and formatted on blur.

The existing PDF import also detects the supported IdoSell `Proforma` header and
reads its unambiguous `Bestellungsdokument` serial from the header table. Monetary
rows and source payment state/deadline are preserved; proforma date is not treated
as the date of an already-issued final invoice. The source PDF remains previewable.
Unknown layouts or ambiguous order serials are rejected. No additional import tab
or separate document-generation/export implementation is introduced.

Legal references reviewed: UStG section 14(4), UStDV section 31(4), official VAT
invoice guidance on number series, and EN16931 BR-CO-25 (positive amount due needs
payment due date or terms). The app's current goods workflow uses an explicit
delivery date and due date; it does not implement all legal invoice types.

German HTML PDFs disable contextual/standard font alternates to preserve ASCII
hyphens when copying invoice numbers and product identifiers. This fixes Chromium's
private-use glyph extraction without replacing the shared Inter font or layout.
The native PDF regression asserts the literal RE-DE invoice number and metadata
labels, not just a visually similar rendering.

The e-invoice UI starts with ZUGFeRD EN16931 selected and its PDF language control
enabled. XRechnung remains selectable; changing the format updates requirements
and language availability as before. No recipient-specific automatic format switch,
new setting, persisted offer field or backend export behavior is introduced.

IdoSell handoff to the German e-invoice module uses an explicit `documentLanguage`
value, defaulting to German independently of the IdoSell module UI language. The
legacy `language` UI value is not used as a document preference. German product
texts are requested explicitly for this handoff even under a Polish/English UI;
ordinary foreign offer/order rendering keeps its existing behavior. The editor's
document language remains manually selectable after import. A recipient country
does not automatically change language, tax treatment or invoice amounts.

Selecting intra-community supply suggests the editable German exemption text
"Steuerfreie innergemeinschaftliche Lieferung gemäß § 4 Nr. 1 Buchst. b i. V. m.
§ 6a UStG." only when the field is empty. The same applies when loading an existing
intra-community draft with an empty reason. Custom text is preserved; switching
back to domestic 19% clears only the unchanged default. Tax amounts are never
changed by this suggestion. Both e-invoice PDF renderers avoid repeating the exemption heading
when it is already part of the reason. XML continues to use category K, zero VAT
and VATEX-EU-IC with the editable reason. No reverse-charge category is introduced.

German offer, order-document and e-invoice company headers use black text while
keeping their existing accent colors for the logo, tables and other design
elements. Ordinary order PDFs derive a presentation-only confirmed paid amount
from booked same-currency payments less refunds, excluding cancelled/pending
attempts and deduplicating IDs, to hide the due date only when fully paid. Unknown
settlement data do not imply payment. Invoice totals and XML are unaffected.
