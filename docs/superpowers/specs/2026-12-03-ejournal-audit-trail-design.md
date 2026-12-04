# E-Journal exact copies and a server-side audit trail

**Date:** 2026-12-03
**Status:** Implemented under the Proactive output style (decisions below are open to correction)
**Context:** RMO 24-2023 Annex B review, items #8 (e-journal) and #13 (audit trail)

## Problem

E-journal (supersedes the renderers in `2026-07-21-bir-ejournal-receipt-files-design.md`):

- It has its own text renderers, so its "copies" differ from what was printed: no
  discounts, VAT breakdown, SC/PWD details, payments, change, buyer, ACCR/PTU or
  supplier footer; MIN and S/N come from general settings, not the terminal.
- X and Z sections compare a DATETIME `report_date` with a date string, so they
  are empty unless a reading was filed at exactly midnight.
- Only `Paid` sales are listed, which leaves gaps in the SI series.
- Returns are labelled with an SI number instead of the MC number, include
  training rows, and exchange slips are missing.

Audit trail:

- Entries are written by the browser only. Logins, POS transactions and settings
  changes are not logged, and no old/new values are kept.

## Approaches

E-journal copies:

1. Extend the parallel text renderers. Small diff, but every receipt change has
   to be made twice, which is how they drifted.
2. **Chosen:** render each document with the printer's own generator and convert
   the ESC/POS bytes to plain text. One layout, so the copy cannot drift.
3. Store the printed text at print time. Exact, but printing is client-side, the
   browser print mode produces no bytes, and past documents would be missing.

Audit trail:

1. Add more browser `logActivity` calls. Cheap, still skippable and forgeable.
2. **Chosen:** the API route that performs the action writes the entry.
3. Database triggers. Catches everything, but cannot know the POS user and is
   hard to ship through the installer.

## Design

E-journal:

- `lib/ejournal/escpos-text.ts` decodes the byte stream (alignment, indent,
  CP437, cut).
- `sales-invoices`: every issued, non-training POS sale of the day, any status,
  rendered as originally issued (sold quantities). A voided one carries a note
  line above the copy, outside the receipt.
- `voided`: the void slip, dated when voided. Keyed by sale date, as before.
- `merchandise-credits`: credit slips and exchange slips, by return date.
- `x-readings`, `z-reading`: the filed readings. X-readings gain a
  `reading_data` JSON snapshot so the copy has the full printed content; rows
  filed earlier render from their columns.
- Recent-sales reprint and the e-journal share one sale loader.

Audit trail:

- `lib/audit-log.ts` writes to `user_activity_logs` (new columns `source`,
  `changes`). It never fails the operation it records.
- Server-logged: login and failed login, sale, void, return, exchange, X and Z
  reading, shift start/end, cash pickup/deposit, POS settings and terminal
  changes (old and new values, secrets masked), data resets, and edits from the
  Edit Product form that change the name, price or cost.
- Server actions and settings pages have no user id in the request, so the back
  office layout keeps it in an `audit_actor` cookie.
- The actor is the user id the request carries. The API has no server-side
  authentication, so this records who the client says it is; closing that needs
  real sessions and is out of scope.
- The log viewer shows old and new values.
- No data reset erases the log, factory reset included (decided 2026-12-03).

## Not covered

Still logged only by the browser, or not at all: product creation and deletion,
bulk price updates, price-list imports, price changes from PO receiving, and
user and user-type changes.

Mid-shift X-reading prints that are never filed, reprints, membership and account
payment receipts, back-office invoices, and tamper-evidence (hash chaining).
Credit and exchange slips still print general-settings MIN/SN (item #4).
