# Accreditation footer, Reset Counter, standalone Z-reading page

## Intent
Three items the user decided on 2026-12-03 while preparing BIR accreditation:
add fields for the software supplier's accreditation footer, increment the Reset
Counter when the accumulated total is reset, and repair `/pos/z-reading`.

## Accreditation footer
- Approaches: (1) store-wide fields in `pos_settings` (chosen: one software
  supplier per install); (2) per-terminal fields, which would repeat the same
  values on every machine.
- Fields: supplier name, address, TIN, accreditation no., date issued, valid
  until (optional, pending the accountant's reading of the validity rule).
- Entered under POS Setup > BIR.
- Printed on sales invoices (thermal, on-screen, large), X/Z/overall readings
  (print and preview), void, credit and exchange slips.
- Nothing prints until at least one field is filled. Once one is, missing rows
  print ruled blank; "Valid Until" prints only when filled.
- Where a slip said "Pos System by Bhagoh", a filled footer replaces it.

## Reset Counter
- The accumulated total is the sum of filed Z-readings, so it is reset only by
  "Clear Sales" and "Factory Reset" in Data Management.
- Clear Sales: +1 on each terminal that had Z-readings or non-training
  transactions. Nothing to reset, nothing counted.
- Factory Reset recreates the terminals, so the highest counter is carried
  over, +1 if anything was reset. This is a deliberate difference from a fresh
  install.
- "Reset Transaction References" leaves Z-readings alone and does not count.
- The BIR sales summary shows the real Reset Counter and Z-Counter.

## /pos/z-reading
It was a stale copy of the POS Z-reading dialog that sent no terminal id. It now
identifies this machine's terminal and opens the same dialog the POS uses.
Admin authorization is still always required there.

## Non-goals
The e-journal, payment and membership receipts, and any new button that resets
the accumulated total by itself.
