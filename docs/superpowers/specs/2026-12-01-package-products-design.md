# Package Products (Bundles) — Design

**Date:** 2026-12-01
**Status:** Draft, pending approval (builder check done; user answered availability + reports)

## Intent

Stores want to sell **one item made of several different products**, the canonical case
being a *Noche Buena Package* (1 spaghetti + 1 sauce + 1 cheese) at a single package price.
The store assembles the package **at the counter when a customer buys it** — packages are
not pre-wrapped and stocked ahead of time. So the package itself never holds stock: selling
one takes stock from each component.

## Goals

- Back office can create a product of type **Package**, list its components (product +
  selling unit + quantity), and give the package its own price and barcode.
- POS sells a package like any other item (scan / search / tap). The receipt shows **one
  line**: `Noche Buena Package  ₱999.00`.
- Selling a package deducts each component's stock through the normal FIFO path, writes a
  stock movement per component, and records the package line's `cost_at_sale` as the sum of
  its components' costs — so profit reports are right.
- A package's **available quantity** is derived from its components:
  `min(floor(component.stock_in_base / component.qty_in_base))` over all components. POS
  and Inventory show that figure; it is never stored.
- Voiding or returning a package restores **exactly the component quantities the sale
  took**, even if the package's recipe was edited since.

## Non-goals (v1)

- Pre-assembled packages with their own stock (an *Assemble* button, like Repackaging).
  Explicitly rejected for now (store assembles at the counter); can be layered on later.
- Returning part of a package (just the cheese). A package is returned as a whole.
- Packages inside packages, and services as components.
- Selling packages from the back-office sales paths (Sales Orders, Sales Invoices,
  `POST /api/sales/transactions`) and from Exchanges. These reject a package line with a
  clear message in v1.
- Per-component price allocation on the receipt or in sales reports.
- Purchase orders, stock adjustments, stock counts, transfers and bad orders on a package.
  A package has no stock to receive or adjust; those screens refuse it.

## Anti-goals

- **A package sale must never silently fail to deduct a component.** Losing stock
  deductions is worse than refusing the sale.
- **Revenue reports must not start counting components as sold items.** Top Products,
  Sales by Product, etc. show the package as what was sold. Only the four stock-planning
  reports listed under *Reports and inventory* add component consumption.
- **BIR numbering is untouched.** A package line is a goods line on a Sales Invoice like
  any other; no new document type, no change to SI sequencing.

## Constraints found in the code

- `products.type` already distinguishes `standard` / `service`, centralised in
  `lib/product-type.ts` (`isService`). `package` becomes a third value there, with an
  `isPackage()` predicate. Its false-default rule must hold: an unknown type behaves as a
  stocked standard product.
- `validateSingleDocumentType` (`app/api/pos/checkout/mixed-cart-validation.ts`) and the
  POS cart's mixed-cart guard (`use-pos.ts`) treat anything non-`service` as goods — a
  package is goods, so it mixes freely with standard products. Verify both stay that way.
- Every sellable product needs a base selling unit (`processSaleLeg` throws otherwise),
  and barcodes live on `product_selling_units`. A package gets exactly one base selling
  unit (factor 1) that carries its barcode and price. No extra selling units for a package
  in v1.
- **Voids and returns restore stock from `sale_items.product_id`**
  (`app/api/pos/void-transaction/route.ts`, `app/api/sales/invoices/[id]/void/route.ts`,
  `lib/pos/process-return-leg.ts`). For a package line that is the package product, which
  has no stock. Each of these must instead restore the recorded components.
- Stock writes are absolute and need `FOR UPDATE` on every feeding read; checkout locks all
  products up front in id order to avoid deadlocks (see `checkout/route.ts`). **Component
  product ids must be included in that up-front lock set**, sorted together with the cart's
  own ids.
- Two product read paths exist (`app/(app)/products/actions.ts:getProducts` and
  `MySqlProductRepository` behind `GET /api/products`, which POS uses). Both must return a
  package's components and derived availability.
- `cost_at_sale` must be `NULL` (not 0) when any component's cost is unknown — see the
  0-vs-NULL rule in `lib/pos/process-sale-leg.ts`.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | **Virtual package** — no own stock; selling deducts components at checkout. | Stock always accurate, no assembly step. Components stay individually sellable in the system even while physically set aside — irrelevant here since assembly happens at the counter. |
| B | Pre-assembled package with its own stock and an *Assemble* / *Disassemble* action. | Matches pre-wrapped baskets, but adds an assembly workflow, logs, and approval. Rejected: the store assembles at the counter. |
| C | Write each component as its own `sale_items` row (price 0) under the package. | Reuses void/return code unchanged, but pollutes every sales report with ₱0 component "sales" and quantities. Rejected (anti-goal). |

The user chose **A**.

## Design

### Data

Migration `160_package_products.ts`:

```sql
CREATE TABLE product_package_components (
  id                       VARCHAR(64) PRIMARY KEY,
  package_product_id       VARCHAR(255) NOT NULL,   -- products.id, type = 'package'
  component_product_id     VARCHAR(255) NOT NULL,   -- products.id, type = 'standard'
  component_selling_unit_id VARCHAR(255) NOT NULL,  -- product_selling_units.id of the component
  quantity                 DECIMAL(12,4) NOT NULL,  -- in the component selling unit's terms
  sort_order               INT NOT NULL DEFAULT 0,
  UNIQUE KEY uq_pkg_component (package_product_id, component_selling_unit_id),
  KEY idx_component (component_product_id)
);

CREATE TABLE sale_item_package_components (
  id                    VARCHAR(64) PRIMARY KEY,
  sale_item_id          VARCHAR(255) NOT NULL,      -- the package's sale_items row
  component_product_id  VARCHAR(255) NOT NULL,
  component_product_name VARCHAR(255) NOT NULL,     -- denormalised, like sale_items
  selling_unit_id       VARCHAR(255) NULL,
  selling_unit_name     VARCHAR(255) NULL,
  selling_unit_factor   DECIMAL(12,4) NOT NULL,
  quantity_base         DECIMAL(12,4) NOT NULL,     -- base units actually deducted
  cost_at_sale          DECIMAL(12,4) NULL,         -- total cost of this component for the line
  batch_source          TEXT NULL,
  KEY idx_sale_item (sale_item_id)
);
```

Column types and collations follow the existing `products` / `sale_items` columns they
reference (check live — see the transfer-tables collation split). If the migration
snapshots the install SQL, mirror it per the factory-reset rule.

`products.type` gains the value `'package'`. It is a DB ENUM (migration 101), so the
migration must `ALTER` the column, not just add the value in `lib/product-type.ts`. A
package's own `products.stock` stays 0 and is never written.

**Warehouses** *(builder's call)*: Verdix keeps one `products` row per warehouse. A
package is a product row in one warehouse, and its components must be product rows **in
that same warehouse**. The component picker filters by the package's warehouse, and save
validates it. A store that sells the package from two locations defines it once per
warehouse, the same way it does every other product.

**Package cost** *(builder's call)*: `products.cost` on a package stays `NULL`. The
form shows the live sum of the components' costs, computed on read. Bulk price update, the
autopricer and the cost-based price-level tools skip packages, so nothing reprices a
package from a stale or zero cost. The real cost is always the one checkout records per
sale.

### Back office — creating a package

- Add/Edit Product: the type selector gains **Package**. Choosing it:
  - hides stock, batches, expiration, reorder level, the Selling Units tab, and markup;
  - shows a **Package Contents** tab: search a product (shared `lib/product-search.ts`),
    pick its selling unit, enter quantity; list rows with remove; at least one component
    required; a component cannot be a package or a service; a product cannot contain
    itself; the same selling unit cannot appear twice (merge quantities instead);
  - shows the **Cost** read-only as the sum of components' current costs (informational).
- Price and barcode are entered as for any product and stored on the package's single base
  selling unit, so price-level, discount and barcode-scan paths work unchanged.
- Changing a product's type to or from Package after it has sales is blocked (it would
  change what filed sales mean). Deleting a product that is a component of an active
  package is blocked with a message naming the package(s).
- Writes go through `app/(app)/products/actions.ts` server actions; component rows are
  replaced wholesale on save, inside the product save transaction.

### POS

- `GET /api/products` returns, for packages, `components[]` and a derived `stock`
  (available packages), so the existing out-of-stock display and quantity limits work off
  one number.
- **Unavailable blocking (decided by the user): a package is blocked if the package itself
  OR any of its components is marked Unavailable.** The block from `83ffa82c` reads the
  separate `products.availability` flag through `isProductUnavailable()`
  (`lib/product-availability.ts`), not stock. So it has to be extended in three places:
  - the POS cart guard (`handleAddItem` in `use-pos.ts`);
  - the checkout guard, which checks the component rows it loads as well as the cart's own
    rows;
  - the availability both product read paths report for a package.

  The message names the component that blocks the sale.
- Cart behaviour is otherwise identical to a standard product: base unit only, quantity,
  discounts, price levels. A package line is goods (Sales Invoice).

### Checkout (`POST /api/pos/checkout`)

- Before the up-front lock: load components for every package line in the cart; add their
  product ids to the id-sorted `FOR UPDATE` set.
- `processSaleLeg` branches on `isPackage(soldProd)`:
  1. writes the package's `sale_items` row (name, price, line_total, base unit) exactly as
     today;
  2. for each component: `qtyInBase = lineQty × component.quantity × component.factor`;
     `deductFromBatches(component, qtyInBase, oversellBlock)`; resolve its cost via the
     same rule as a normal line; `updateStockAndRecordMovement(component, -qtyInBase,
     'sale', saleId, …, "POS Sale: <saleId> (Package: <name>)")`; insert a
     `sale_item_package_components` row;
  3. sets the package line's `cost_at_sale` to the sum of component costs, or `NULL` if any
     is unknown.
- Oversell rules apply per component exactly as for a standard line: with oversell blocked,
  a short component fails the whole sale with a message naming the component.
- Tax: the package line uses the package product's own `vat_status`, like any product. (A
  package mixing VAT and VAT-exempt items must be set up by the store with the right
  status; no per-component tax split in v1.)
- Loyalty points: the package earns according to the package product's own `earns_points`.

### Voids and returns

- The back-office invoice void (`app/api/sales/invoices/[id]/void/route.ts`) restores
  from `sales_invoice_items`, not `sale_items`. For a POS-sourced invoice it must reach the
  component records through the linked POS sale (same `reference`).
- `void-transaction`, invoice void, and `processReturnLeg`: when the `sale_items` row's
  product is a package (detected by the presence of `sale_item_package_components` rows for
  that line, not by the product's current type), restore each recorded component's
  `quantity_base × (returnedQty / soldQty)` instead of the package's own stock. Restoring
  from the snapshot, not the current recipe, keeps a recipe edit from changing what a void
  gives back.
- Returns accept whole packages only (integer package quantities).

### Paths that refuse packages in v1

Sales Orders (create/deliver), Sales Invoices created in the back office,
`POST /api/sales/transactions`, Exchanges, Purchase Orders, stock adjustments (single and
bulk), stock counts, transfers, bad orders, repackaging. Each returns a plain error
("Package products can only be sold from the POS" / "Package products have no stock of
their own"). Product pickers in those screens should exclude packages where a picker
already filters by type.

### Reports and inventory

- Sales reports are unchanged: they read `sale_items`, so the package appears as one
  product with its revenue and (summed) cost.
- **Stock-planning reports count component consumption (decided by the user).** Four
  reports answer "how fast is this item leaving the shelf" from `sale_items`, so they would
  show spaghetti emptied through packages as slow-moving. Each one adds the component
  quantities from `sale_item_package_components`, on valid (non-voided) sales, in base
  units:
  - `app/api/reports/velocity/route.ts` (Fast & Slow Moving)
  - `app/api/reports/stock-sales/route.ts` (Stock & Sales Summary)
  - `app/api/reports/out-of-stock/route.ts` (last-sold date)
  - `app/api/products/[id]/sales-history/route.ts`

  Returns reduce those quantities the same way they reduce ordinary lines. Revenue reports
  (sales by product, top products, readings) do NOT add components.
- Stock movements and inventory history show each component's deduction with the package
  note.
- Inventory list shows a package with a **Package** badge and its derived availability; no
  stock-adjust actions.

## Left to the builder

- Exact UI layout of the Package Contents tab (follow the Selling Units tab's style).
- Whether derived availability is computed in SQL or JS on the two read paths — must agree.
- Test plan: unit tests for availability math and cost summing; E2E for create package →
  sell at POS → component stock drops → void → stock restored; oversell-blocked failure.
