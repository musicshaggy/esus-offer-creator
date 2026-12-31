# Local maintenance verification: 2.2.1 (unpublished)

Base: synchronized upstream/fork 2.2.0 (`bebcfa0`). Branch:
`codex/fix-invoice-import-and-rounding`. Historical release checks follow below.

- Preserve complete PDF amounts with whitespace/dot thousand separators.
- All exports use strict local and official validation. Rounding confirmation,
  host dialog, bypass propagation and exception-specific tests have been removed.
- German order documents reconcile quantities and actual order prices, show
  shipping once as a line, and localize country names using local ICU data.
- Buyer VAT is absent from German offers/confirmations/delivery notes, and moved
  to right-hand metadata on invoices. Delivery recipients remain separate.
- Regression checks include real synthetic PDF extraction versus order data,
  multiple positions/quantities, grouped thousands, mixed shipping tax review,
  and strict rejection of obsolete rounding bypass requests.
- The existing 2.2.0 UI test assumed that imported invoices were dirty and that
  discarded invoices remained loaded. Tests now explicitly edit before checking
  unsaved-change dialogs and reload after discard; product behavior is unchanged.

# Release 2.1.0

This release versions the reviewed integration without changing its document or
invoice functionality. Source publishing configuration remains upstream-oriented;
the fork installer uses a build-only override for the fork update channel.

The release installer is rebuilt from the versioned source, then checked using the
Node package comparison and packaged Electron integration test. Earlier 2.0.0
integration results below remain historical evidence for the same functional
source; the final release artifact hashes identify the distributed binaries.

# Upstream integration verification

Date: 2026-10-28. Branch: `codex/integrate-upstream-2.0`.

## Scope

Merge upstream 2.0.0 (`ad4742e`) into the reviewed fork (`00542c0`), preserving
German document templates and all e-invoicing features. PL/EN/HU offer and order
renderers are copied from upstream rather than reconstructed. Retain upstream
sidebar/editor changes, IAI-ID lookup, PM reports and exports.

## Current checks

- Reviewed German template and invoice backend files match their pinned fork
  versions; the shared German design data and fonts remain unchanged.
- Source parity checks 5,776 files against upstream 2.0.0, explicitly removing only
  the documented German/e-invoice integration adapters before comparison.
- Node suite after packaging: 7 tests passed, 0 failures, 0 skipped, including
  the comparison of the actual Windows package against the integration source.
- Python invoice suite: 47 tests passed.
- The author's unmodified `scripts/ui-smoke.cjs`: passed, including 24 preserved
  fields, offer workflows, report export, classic/modern PDFs, Excel export and
  independent saved document options.
- Extended invoice Electron checks: passed for PDF import, Polish UI, XRechnung,
  English ZUGFeRD, original offer persistence and IdoSell draft handoff.
- Nine offer PDF cases cover German shipping (none/net/gross) and upstream
  classic/modern PL/EN/HU output. Language-dependent controls and invoice sidebar
  navigation are also checked.

The former all-language shipping assertion was replaced with distinct documented
expectations: German totals include the shipping line; upstream classic foreign
output shows goods totals with separate delivery terms, and upstream modern output
includes delivery in its final amount. The upstream code itself is unchanged.

The Windows x64 integration package was built from `a599a70` using the existing
electron-builder/NSIS workflow with publishing disabled. Packaged Electron
integration checks passed for PDF import, XRechnung, English ZUGFeRD, offer
persistence, nine offer PDF cases, sidebar navigation and IdoSell draft handoff.
The setup executable is intended for manual acceptance; the installation process
has not been exercised automatically. The earlier package results below refer to
1.8.0 only. Live shop/PDF comparison remains pending.

## Earlier 1.8.0 verification (historical)

### Verification and change scope – Version 1.8.0

Date: 2026-10-28. The comparison baseline is the fork's last published feature
branch commit (`b3489df`). Its existing e-invoicing integration is extended;
PDF import, requirements checks and both export formats remain available.

## Changes since the last push

- Shared German layouts for offers, order confirmations, delivery notes, IAI
  invoices and ZUGFeRD PDFs; centralized design values, bundled Inter fonts and
  consistent complete footers. Foreign-language company profiles are retained.
- Revised addresses, metadata, tables, totals, page breaks and closing text.
  Offer shipping is included as a calculated line; delivery notes exclude shipping.
- Delivery notes show the IdoSell order number, optional customer purchase-order
  number and delivery date. Additional document fields can be edited manually.
- IdoSell product names follow the selected DE/PL/EN/HU document language, with a
  cache and fallback to original names when translations are unavailable.
- Orders can open directly as drafts in the existing e-invoicing workspace.
  Billing details, order lines and prices are mapped; unverified invoice, tax and
  payment details remain for review. Manual PDF import stays available.
- ZUGFeRD improvements include two-decimal PDF prices with full XML unit-price
  precision, corrected supplier identifiers, payment text, and clearer payment,
  tracking-number and customer-note placement.
- Version 1.8.0, matching installer resources and additional checks without new
  npm dependencies.

## Automated verification

```powershell
npm.cmd test
.\runtime\python\python.exe -X utf8 -m unittest discover -s invoice -p 'test_*.py'
```

Node tests cover official resource hashes including the Git index, explicitly
allowed changes against the original 1.7.3 source, dependency and package
preservation, and localized product-text requests. Python tests cover imports,
order drafts, required fields, numeric precision, XML output and PDF behavior.
The package comparison requires an existing local build; otherwise it is
explicitly skipped.

`tests/electron-smoke.cjs` uses isolated test storage and controlled order data.
It checks offer workflows, navigation, languages, PDF import, XML/ZUGFeRD export,
shipping totals and order handoff, including cancel/confirm when replacing a
draft. Its entry point is `tests/smoke-app`; `--package-test` also checks the local
Windows package. Required local PDF samples are not published.

The most recent complete verification before publication passed 47 Python tests,
6 Node tests and Electron integration checks against source and the Windows
package. The commit-time rerun is also reported in the pull request. A synthetic,
reviewed order draft was checked with the official XRechnung/CII validators.

## Limits

Source parity explicitly permits the authorized layout, shipping, document-field
and integration changes. It does not claim every file is unchanged or every
original workflow has been manually exercised.

An end-to-end comparison of the same live shop order against its PDF invoice
remains outstanding. Product text and order mapping have been checked with
controlled responses. Missing values and supported tax cases still require
review after import. Tests do not constitute general DIN or legal certification.

## Packaging and Git

Windows setup uses the existing electron-builder/NSIS workflow and contains the
private invoice resources. Installer binaries, runtimes, node_modules, credentials,
user settings and sample invoices are excluded from source commits. Component and
build details are documented in `ARCHITEKTUR.md`.

## Integration test installer

Source commit: a599a70. Windows x64 setup, version 2.0.0.
SHA256: 92CC52F250F4F9D3EE17D6DCF7C292FCA35FBAF984B7D465BB5E33F7BFD73407
Local test artifact only; not published as a GitHub release.


## Release 2.1.0 artifact verification

Built from source commit 2741b81. All 7 Node tests passed with no skips, including
the source/package comparison. Packaged Electron integration passed. Installer
SHA512 matches latest.yml; bundled update configuration targets the fork.
Installer SHA256: 9971674EE768105BE9C53CB09CD2DF4897A6A8DA2F5B368F00CF169947AA1056


## PDF thousands regression fix (2026-11-30)

Based on the synchronized upstream/fork 2.2.0 commit `bebcfa0`.
Before the repair, `11 960,70 €` was read as `960.70`; this also corrupted derived
unit prices, line tax/gross amounts and invoice totals. The amount parser now
validates and reads the entire cell, supporting ordinary/non-breaking whitespace
and correctly grouped dots. Invalid groups and multiple values are rejected.

Three added Python tests cover monetary formats, rejection of ambiguous input,
and the complete mocked PDF import including line prices, totals and amount due.
All 50 Python tests passed. Six Node checks passed; the unmatched-version local
Windows-package check was explicitly skipped because no new installer was built.
The existing upstream test's stale 2.1.0 expectation was updated to the actual
2.2.0 version; source-preservation checks allow only the documented amount parser
change within the previously pinned invoice importer.
Six private local PDFs were also reimported successfully, including both variants
of the reported invoice. Line net/tax/gross sums match the imported totals.
No customer PDFs were added to Git. Invoice rounding rules remain unchanged.

## Previous local installer verification (2.2.1, before VAT-rule alignment)

- 54 Python tests passed, including real synthetic PDF table extraction, order/PDF
  amount reconciliation, new net-price/discount-column tables, explicit IdoSell
  `orderWorthCalculateType=net` versus `gross`, and both official XML export paths.
- 14 Node tests passed with no skips, including the freshly built archive/resource
  comparison and preservation checks for the original foreign document renderers.
- The author's unchanged UI smoke passed. Extended source and packaged Electron
  tests passed: Polish invoice editor, PDF import, order draft transfer, offer
  persistence, XRechnung/ZUGFeRD exports, and printed German confirmation/delivery/
  invoice PDFs with separate shipping, localized countries and correct buyer VAT.
- Six private original PDFs were reimported: monetary line sums and quantities
  reconciled with imported totals. No customer PDF was committed.
- Rendered German confirmation, ordinary invoice and ZUGFeRD samples were inspected.
- The public shop v7 API schema confirms the calculation mode field. A live read of
  test order 56279 was not possible because stored credentials could not be decrypted
  in the test runtime; no shop request or mutation occurred through that failed check.
- The supplied proforma's positions are arithmetically correct but their rounded VAT
  sum (81.42 EUR) differs from VAT on total net (81.41 EUR). This remains blocking in
  the then-current local invoice validator. Superseded by the VAT-rule alignment below.
- Installer SHA256: 346D7054301B18F1E43528B51E659C961020199ECBBB4227894E09CD89B584D4
- Installer size: 206554299 bytes. This replaces the earlier local 2.2.1 test binary.
  No commit, push, release, installer execution or upstream PR was performed.

## VAT-rule alignment (local, unpublished)

The extra local exact-equality check for VAT on total net has been removed. The
original official validators, remaining local arithmetic and mandatory-field
checks are unchanged. No confirmation dialog, override flag or amount rewriting
has been added. Private source PDFs and generated test invoices remain excluded
from source control.

Regressions cover DPD (428.49 net, 81.42 VAT, 509.91 gross) and FedEx
(435.21 net, 82.69 VAT, 517.90 gross), without changing those values. Both formats
must pass official check and export; ZUGFeRD also verifies PDF/A and exact embedded
XML. A five-euro VAT error, incorrect quantity, broken position arithmetic, sum
mismatches and an incorrect amount due must still fail; no output is written on
an official validation failure, even with an obsolete request override flag.

Validation completed for the VAT-rule alignment:
- All 57 Python tests passed; the official rejection regression also verifies
  that local preflight succeeds first, so rejection genuinely comes from the
  official validator. Both reviewed private proforma amount sets were re-read
  and exported with synthetic test metadata without changing financial values.
- All 14 Node tests passed with no skips, including current checks/importer/model/
  exporter/validator resource parity with the freshly packaged application.
- Source and packaged Electron integration passed, including the direct host
  export of the DPD position-rounded VAT in both formats without an override.
- The UI test now waits for defaults/dialog readiness rather than a fixed delay;
  application initialization and unsaved-change behavior were not changed.
- Current installer SHA256:
  E9F4C671329CE065E9AB91AFE97838B738E07293E7F4152DA99DE2C2735BA835
- Current installer size: 206554340 bytes. Version remains unreleased 2.2.1.
  This supersedes the earlier local test binary. No commit, push or release.

The API order workflow still uses the shared editor and exporters, but gross-only
shipping fees and missing invoice metadata require review/completion. This VAT-rule
change neither adds missing API fields nor proves a live order-to-PDF comparison.

## Unified metadata and proforma regression checks (local, unpublished)

Approved final-invoice number proposal: `RE-DE-{IdoSell orderSerialNumber}`, without
a month component or workstation-local counter. Original invoice PDF numbers are
preserved. Existing login-based German PDF defaults are replaced. This is not a
central ledger or duplicate-issuance lock; the workflow supports one final invoice
per order, not advance/partial invoice issuance.

New checks cover current issue-date suggestions versus actual dispatch dates,
zero-/14-day payment terms and year boundaries, missing/invalid dispatch dates,
processed versus pending/cancelled/unknown payments, same-currency amounts,
duplicate transactions, domestic 19% ancillary fees, ambiguous VAT, and preserved
source amounts/deadlines in proforma input. Mandatory delivery date is retained;
the redundant service-period field is omitted from German goods invoices.

The supported proforma header and unambiguous order number are detected within
its header table. Ambiguous source IDs are rejected. Invoice/proforma monetary
tables retain the prior net/gross and optional-discount-column checks. Private
proformas 56279 and 56280 were imported through the actual existing bridge and
exported with test-only completed metadata through both official formats. Their
financial values were unchanged. The source UI test also imported the actual
56280 proforma through the existing PDF-import button and checked the preview,
new number, required delivery date, totals, paid/due values and source
payment deadline. Original final invoice import and order handoff still pass.

The public shop API schema and the actual authenticated order 56280 were reviewed
read-only. Its Orders API payment status `n` corresponded to an unbooked payment
in the payment event log, despite the separate payment endpoint calling the
transaction `processed`. The importer now ignores `n` as a receipt. Unknown codes
still require review. The live order imported as net 435.21, VAT 82.69, gross
517.90, paid 0.00 and due 517.90, matching the source proforma's monetary values.
Its due-date proposal (issue date plus zero API payment days) differs from the
explicit proforma deadline; contractual terms must be reviewed. No dispatch date
was supplied. At the user's request the missing delivery date now defaults to
today for their invoice-on-dispatch workflow, with an explicit review note.
Recognized dates remain unchanged. No invoice or payment API mutation was added.

Invoice date controls now display/accept DD.MM.YYYY with a Polish DD.MM.RRRR
placeholder and example. ISO remains the draft/XML format; invalid calendar dates
remain subject to validation. ZUGFeRD EN16931 is the initial export selection.

Final metadata/proforma build results:
- All 69 Python tests passed.
- All 19 Node tests passed with no skips, including current source/archive/runtime
  resource parity and preservation checks for original foreign templates.
- Original author's unmodified UI smoke passed. Extended source and packaged UI
  tests passed, including original invoice import, IdoSell handoff, the real
  proforma import via the existing PDF button and both official export formats.
- Generated invoice PDFs were checked for literal/copyable ASCII RE-DE numbers,
  correct headings, Rechnungsdatum, due date and one actual delivery date.
  The redundant invoice service-period control/text is absent. Document edits
  refresh validation messages and a suggested due date without resetting fields.
- Current installer SHA256:
  42D2F869423302474510B99AD0FD598678A2AAE394DEA2F1BC4F94BF4C1B5A1B
- Current installer size: 206557985 bytes. This supersedes previous local 2.2.1
  binaries. No commit, push, merge, release or installer execution was performed.

Payment and presentation acceptance (read-only live API review):
- PayPal 56286: gross/paid 124.74, open 0.00; retry case 56285 counts only the
  successful 124.85 receipt and ignores its cancelled attempt.
- Klarna 56274 and 56248: paid 133.85 and 121.64 respectively, open 0.00;
  cancelled attempts are ignored. PayPal/Klarna use online-service code 68.
- Bank prepayment 56280: paid 0.00, open 517.90; 56259: paid 1661.72, open 0.00.
  Explicit Przelew selects credit-transfer code 30, not a guessed SEPA code.
- Trade credit 55863: paid 0.00, open 16898.00; 55695: paid 7794.40, open 0.00;
  55044 counts one booked 3579.12 receipt despite multiple cancelled attempts.
  The method remains unconfirmed because trade credit alone does not establish
  the transfer method. XRechnung preflight correctly requests that confirmation.
  All three also pass official XRechnung validation after explicit credit-transfer
  selection; this selection is not represented as an automatically imported fact.
- Nine representative non-cancelled orders passed ZUGFeRD XML and PDF/A export.
  The six with an explicit payment method also passed XRechnung directly. Test
  invoice numbers and buyer references were used only in temporary test exports;
  source monetary values were unchanged. No invoice/payment record was written
  to IdoSell. Local private API fixtures are ignored and not packaged/committed.
- Refund/cancelled examples were inspected for settlement calculation only;
  cancelled orders were not treated as authorization to issue invoices. Booked
  partial payments/refunds, unknown statuses/currencies and retries have synthetic
  regression coverage; no live partial-payment example was found in the sample.
- German invoice PDFs now omit any additional delivery-address line, including
  different locations, while keeping XML delivery data. They use the ESUS IT Team
  signature; offers and confirmations retain personal signatures. Fully paid
  invoices hide the PDF due date; open invoices show it in the payment line.
- Successful exports no longer create validation.json sidecars. Regression checks
  still verify returned report hashes, official-rule failures and PDF/A compliance.
- Code-list reference: https://docs.peppol.eu/poacc/billing/3.0/codelist/UNCL4461/
- Final build: 67 Python tests, 16 Node tests (no skips), archive/resource parity
  and the full packaged Electron smoke passed. Both official exports, original
  offer persistence, German PDF printing, foreign classic/modern templates, order
  handoff and real proforma import were exercised. Installer remains local and
  unreleased; no commit, push or installation was performed.

Editable exemption-text follow-up:
- The selected intra-community tax case suggests the agreed German legal text
  only for an empty field; custom reasons survive tax-case switches. Switching
  to domestic 19% clears only the unchanged default. Draft loading applies the
  same suggestion without altering tax amounts, rates or payment data.
- The German PDF avoids repeating the exemption heading when included in the
  reason. XML category K, VATEX-EU-IC and the supplied text are preserved.
- All 15 ZUGFeRD tests passed, including intra-community XML and single-occurrence
  PDF text. All 17 Node checks passed with no skips. Packaged Electron smoke
  passed, including the actual tax selector, automatic fill, default clearing,
  preservation of manually edited text, original workflows and both exports.
- The current installer hash/size above supersede the earlier payment build.

Payment-line and company-header presentation follow-up:
- Exemption text is rendered once in both e-invoice PDF paths. Full German reasons
  are not prefixed again, including whitespace-wrapped headings; custom short
  reasons retain an explanatory heading. The editable field and XML are unchanged.
- Due dates move from header metadata to the payment line for open invoices,
  for example: Zahlung: Kauf auf Rechnung – fällig am 21.10.2026. Fully paid
  invoices omit the due-date caption; missing payment text retains a standalone
  due-date label so a required deadline is not lost. XML dates remain unchanged.
- German ordinary order PDFs derive known settlement for that presentation decision;
  cancelled retries, repeated IDs and repayments are covered. Unknown payment data
  never imply full payment. Existing invoice totals remain untouched.
- The upper-right company block is black in German offers, confirmations, delivery
  notes, ordinary invoices and ZUGFeRD PDFs. Logo, accent bar and table colors remain
  unchanged. Actual jsPDF text uses grayscale black (0); the color test accepts
  grayscale and RGB black, not just RGB. The native PDF black header is also tested.
- All 69 Python tests and 18 Node tests passed. PDF render tests cover all e-invoice
  languages, one exemption sentence, payment-line due dates and unchanged CII XML.
  The German invoice layout was also rendered and visually inspected locally.
- Packaged Electron smoke passed after the verified grayscale-black test correction,
  including actual offer PDF colors, black order-document headers, payment-line
  placement, original foreign templates, PDF import and both validated exports.

Document/UI language separation follow-up:
- The IdoSell e-invoice handoff sends explicit documentLanguage=de. German product
  text lookup no longer depends on selecting German as the order module UI language.
  The invoice editor ignores the legacy UI language value for document selection,
  defaults to German and still permits explicit/manual document-language choices.
- The product lookup regression runs the real helper under Polish module UI with
  an explicit German document request; German text loads while source product names
  and quantities remain unchanged. Ordinary Polish documents retain their previous
  lookup behavior. Missing translations keep the original-text warning/fallback.
- All 19 Node checks passed, including package parity. Packaged Electron smoke
  passed with a Polish-language handoff and confirmed German document selection
  and German item description, plus original offers, PDF import and both exports.
- The e-invoice UI itself is still Polish. Global app UI localization was deferred
  at the user's request and is not included in this document-language bug fix.

Source submission (approved after manual acceptance):
- The user reported positive manual tests and authorized committing/pushing these
  maintenance changes to the existing fork feature branch. Original/fork master
  both remain at bebcfa0; the existing fork-only draft PR #3 is reused.
- Source changes, regression tests and English documentation are included. Local
  installers, runtimes, API credentials, private order fixtures and generated PDFs
  remain ignored. No upstream PR or release is created automatically.
