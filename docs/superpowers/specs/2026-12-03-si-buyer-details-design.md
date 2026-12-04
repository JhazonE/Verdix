# Buyer details on the POS Sales Invoice

## Intent
BIR expects a sales invoice to carry the buyer's name, address, TIN and business
style. Approved by the user 2026-12-03: take them from the customer record,
allow typing them at tender for a walk-in who asks, and when there is no buyer
still print the lines blank so they can be written by hand.

## Approaches
1. **Snapshot on the sale (chosen).** Store the four values on
   `sales_transactions`. A reprint shows what was issued even if the customer
   record changes later.
2. Read from the customer record at print time. Less storage, but a reprint
   changes when the record is edited, and walk-ins could not be recorded.

## Design
- `customers` gains `tin` and `business_style`, editable on the customer forms.
- `sales_transactions` gains `buyer_name`, `buyer_address`, `buyer_tin`,
  `buyer_business_style` (NULL when blank).
- Tender screen: four optional fields, prefilled from the selected customer
  (billing address, else address).
- Checkout stores what the tender screen sent; a client that sends nothing gets
  the customer record's values.
- Receipt (thermal, on-screen, large invoice, reprint) always prints
  "Sold To / Address / TIN / Business Style", blank ruled when unknown.

## Non-goals
Back-office sales invoices, the e-journal, and importing/exporting the two new
customer columns.
