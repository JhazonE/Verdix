# Software version, online/offline indicator and sales adjustment slips

**Date:** 2026-12-03
**Status:** Implemented under the Proactive output style (decisions below are open to correction)
**Context:** RMO 24-2023 Annex B review, items #5 (sales adjustment documents), #10 (name
and version on the log-in, home and splash screens) and #11 (online/offline indicator)

## Problem

- The version shows on the two login screens only. The splash screen, the back office and
  the POS screen do not show it, and the back office login does not print the system name.
- There is no online/offline indicator. The Cloud/Local badge says where the database is,
  not whether it can be reached.
- The exchange slip does not carry the number of the invoice being adjusted.
- The merchandise credit and exchange slips print the general-settings MIN and S/N (the
  exchange slip prints neither) and no ACCR/PTU. The browser-print credit slip shows the
  order number where the invoice number belongs.
- The void, credit and exchange slips print "VAT REG TIN" for a non-VAT store.

## Approaches for the online/offline indicator

1. The browser's `navigator.onLine`. Free, but wrong both ways: a local install works
   with no network, and a terminal can have internet while the server is down.
2. **Chosen:** each screen asks the POS server to reach its database. "Online" means a
   sale can be saved. Browser network events only trigger an immediate re-check.
3. Also probe the public internet. Adds an outside dependency that selling does not need.

## Design

- `components/software-version.tsx`: system name (custom name respected) and version, on
  the back office sidebar, the POS header and the back office login. The Electron splash
  prints the version.
- `GET /api/system/status` runs `SELECT 1`. `components/connection-status.tsx` polls it
  every 15 seconds and shows Online or Offline on both logins, the back office header and
  the POS header. `/api/health` stays database-free for the launcher.
- `lib/slip-header.ts`: one heading for the void, credit and exchange slips, printed and
  browser-print: TIN label by VAT registration, and the MIN, S/N, ACCR and PTU of the
  terminal that issued the slip, which the return and exchange APIs now send back.
- The exchange slip prints `Ref SI NO.` (the invoice adjusted) beside its own `SI NO.`.
- The e-journal passes the same terminal and reference to the same generators.

## Not covered

The price-check kiosk and customer display show no version or status. A terminal with no
MIN or S/N configured still prints the placeholder numbers the receipt prints.
