# Package Products (Bundles) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a store create a *Package* product (e.g. Noche Buena = 1 spaghetti + 1 sauce + 1 cheese) that sells at the POS as one line, deducts each component's stock, and restores the recorded components on void/return.

**Architecture:** A third `products.type` value `'package'`. The recipe lives in `product_package_components`, and the package never holds stock. `processSaleLeg` writes the package's one `sale_items` row, then deducts each component through the normal FIFO + stock-movement path. It snapshots what it took into `sale_item_package_components`, which voids, returns and the stock-planning reports read. All package logic lives in `lib/package-components.ts` so the many call sites stay thin.

**Tech Stack:** Next.js 16 server actions / route handlers, raw `mysql2/promise`, Zod + react-hook-form, `tsx` unit tests (`npm run test:unit`), Playwright E2E.

**Spec:** `docs/superpowers/specs/2026-12-01-package-products-design.md` (read it first; this plan argues from it).

## Global Constraints

- `products.type` is a DB ENUM: migration must `MODIFY` it to `ENUM('standard','service','package') NOT NULL DEFAULT 'standard'`.
- A package's `products.stock` stays `0` and is never written; its `products.cost` stays `NULL`.
- Unknown / missing type must behave as `standard` (`isService`/`isPackage` both false-default).
- `cost_at_sale` is `NULL`, never `0`, when any component's cost is unknown.
- Voids/returns restore from `sale_item_package_components` (the snapshot), never from the current recipe.
- A package is blocked at POS if the package OR any component is `Unavailable` (`isProductUnavailable`). The message names the blocking component.
- Components: same `warehouse_id` as the package; type `standard` only; never the package itself; each selling unit at most once; at least one component; quantity > 0.
- Revenue reports are untouched. Only velocity, stock-sales, out-of-stock and product sales-history add component consumption.
- Refusal copy: `"Package products can only be sold from the POS."` (sales paths) and `"Package products have no stock of their own."` (stock paths).
- BIR SI numbering untouched; a package line is a goods line.
- Unit tests: never `process.exit(0)` in a test file; register each new file in `tests/unit/run.ts`.

## Review Focus

1. **Recipe edited after a sale, then the sale is voided**: restores exactly what was taken, not the new recipe. Pinned in Task 4.
2. **Same component in two packages in one cart, plus that component sold on its own**: the lock set dedupes ids, and the stock deduction is cumulative and correct. Pinned in Task 3.
3. **Component short with oversell blocked**: the whole sale rolls back, the SI number is not consumed, and the error names the component. Pinned in Task 3.
4. **Partial return of a 2-package line**: returning 1 restores half of each component, and the negative component rows net out in the reports. Pinned in Task 4 and Task 8.
5. **Package edited to point at a component in another warehouse via a bypassed UI**: rejected server-side. Pinned in Task 6.

---

### Task 1: Schema + product type

**Files:**
- Create: `scripts/migrations/160_package_products.ts`
- Modify: `scripts/migrations/index.ts` (register after 159)
- Modify: `lib/product-type.ts`
- Modify: `tests/unit/product-type.test.ts`

**Interfaces:**
- Produces: `type ProductType = 'standard' | 'service' | 'package'`; `PRODUCT_TYPES = ['standard','service','package']`; `isPackage(product: { type?: string | null }): boolean`. Tables `product_package_components` and `sale_item_package_components` exactly as in the spec's *Data* section.

- [ ] **Step 1: Extend `tests/unit/product-type.test.ts`**
```ts
assert.equal(isPackage({ type: 'package' }), true);
assert.equal(isPackage({ type: 'standard' }), false);
assert.equal(isPackage({}), false);
assert.equal(isPackage({ type: 'bundle' }), false);
assert.equal(isService({ type: 'package' }), false, 'a package is goods, not a service');
assert.deepEqual([...PRODUCT_TYPES], ['standard', 'service', 'package']);
```
- [ ] **Step 2: Run `npm run test:unit`.** Expected: product-type fails (`isPackage` not exported).
- [ ] **Step 3: Implement `isPackage` and the extended type in `lib/product-type.ts`.**
- [ ] **Step 4: Write migration `160_package_products`** (timestamp `2026-12-01_10-00-00`). Follow the idempotent pattern of 159: check `INFORMATION_SCHEMA` before each change. `MODIFY` the ENUM, then `CREATE TABLE IF NOT EXISTS` both tables. Before choosing column types and collation, read `SHOW CREATE TABLE products` and `SHOW CREATE TABLE sale_items` and match their id columns. `down()` drops both tables and reverts the ENUM only if no row has `type='package'` (otherwise throws).
- [ ] **Step 5: Run `npm run migrate` then `npm run test:unit`.** Expected: migration prints ✅ for 3 changes; product-type passes.
- [ ] **Step 6: Add the migration to the factory-reset post-snapshot list.** It is schema, not seed data, so confirm that `applyPostSnapshotSeeds` in `lib/factory-reset.ts` needs nothing. Note the result in the commit message.
- [ ] **Step 7: Commit** `feat(packages): product type 'package' + component tables (migration 160)`.

---

### Task 2: Pure package helpers + DB loaders

**Files:**
- Create: `lib/package-components.ts`
- Create: `tests/unit/package-components.test.ts` (register in `run.ts`)

**Interfaces:**
- Produces:
```ts
export interface PackageComponent {
  componentProductId: string; componentName: string;
  sellingUnitId: string; sellingUnitName: string; factor: number;
  quantity: number;            // in the selling unit's terms
  stock: number;               // component products.stock (base units)
  availability: string | null; // component products.availability
  cost: number | null;         // component products.cost (base unit)
  warehouseId: string | null; type: string | null;
}
export function componentQtyBase(c: Pick<PackageComponent,'quantity'|'factor'>, packageQty: number): number; // packageQty × quantity × factor
export function packageAvailableQty(components: PackageComponent[]): number; // min floor(stock / qtyBase(1)); 0 when empty; never negative
export function packageBlockingComponent(components: PackageComponent[]): string | null; // name of first Unavailable component
export function packageComponentCostSum(components: PackageComponent[]): number | null; // Σ cost×quantity×factor; null if any cost null
export function validatePackageRecipe(
  pkg: { id?: string; warehouseId: string | null },
  components: PackageComponent[],
): string | null; // first error message, or null
export async function loadPackageComponents(packageIds: string[], conn?: any): Promise<Map<string, PackageComponent[]>>;
export async function assertNoPackages(productIds: string[], message: string, conn?: any): Promise<void>; // throws Error(message) when any id is a package
export const PACKAGE_SALES_REFUSAL = 'Package products can only be sold from the POS.';
export const PACKAGE_STOCK_REFUSAL = 'Package products have no stock of their own.';
```
`loadPackageComponents` makes ONE query: `product_package_components` JOIN `products` JOIN `product_selling_units`, ordered by `sort_order`. It uses `conn.query` when a connection is given and `query()` otherwise.

- [ ] **Step 1: Write failing tests** in `package-components.test.ts`. Build components with a small factory:
```ts
// availability: spaghetti 10 pcs ×1, cheese 5 pcs ×1, sauce 1 case(factor 12) holding 30 pcs ×1 case
assert.equal(packageAvailableQty([c({stock:10}), c({stock:5}), c({stock:30, factor:12})]), 2); // 30/12 = 2
assert.equal(packageAvailableQty([]), 0);
assert.equal(packageAvailableQty([c({stock:-3})]), 0);
assert.equal(componentQtyBase(c({quantity:2, factor:12}), 3), 72);
assert.equal(packageBlockingComponent([c({componentName:'Spaghetti'}), c({componentName:'Cheese', availability:'Unavailable'})]), 'Cheese');
assert.equal(packageBlockingComponent([c({availability:' unavailable '})]) !== null, true);
assert.equal(packageComponentCostSum([c({cost:40, quantity:1}), c({cost:2.5, quantity:2, factor:12})]), 100);
assert.equal(packageComponentCostSum([c({cost:40}), c({cost:null})]), null);
// recipe validation
assert.match(validatePackageRecipe({ id:'P', warehouseId:'W1' }, [])!, /at least one/i);
assert.match(validatePackageRecipe({ id:'P', warehouseId:'W1' }, [c({warehouseId:'W2'})])!, /same warehouse/i);
assert.match(validatePackageRecipe({ id:'P', warehouseId:'W1' }, [c({type:'package'})])!, /cannot contain another package/i);
assert.match(validatePackageRecipe({ id:'P', warehouseId:'W1' }, [c({type:'service'})])!, /service/i);
assert.match(validatePackageRecipe({ id:'P', warehouseId:'W1' }, [c({componentProductId:'P'})])!, /itself/i);
assert.match(validatePackageRecipe({ id:'P', warehouseId:'W1' }, [c({sellingUnitId:'U1'}), c({sellingUnitId:'U1'})])!, /twice/i);
assert.match(validatePackageRecipe({ id:'P', warehouseId:'W1' }, [c({quantity:0})])!, /greater than 0/i);
assert.equal(validatePackageRecipe({ id:'P', warehouseId:'W1' }, [c({warehouseId:'W1'})]), null);
```
- [ ] **Step 2: Run `npm run test:unit`.** Expected: FAIL (module missing).
- [ ] **Step 3: Implement the pure functions** with `isProductUnavailable` from `lib/product-availability.ts`.
- [ ] **Step 4: Implement the two DB functions** (`loadPackageComponents`, `assertNoPackages`).
- [ ] **Step 5: Run `npm run test:unit`.** Expected: package-components passes.
- [ ] **Step 6: Commit** `feat(packages): component helpers (availability, cost, recipe validation)`.

---

### Task 3: Selling a package at checkout

**Files:**
- Modify: `lib/pos/process-sale-leg.ts`
- Modify: `app/api/pos/checkout/route.ts:313-374` (lock set + unavailable guard)
- Create: `tests/unit/process-sale-leg-package.test.ts` (register in `run.ts`)

**Interfaces:**
- Consumes: `isPackage`, `loadPackageComponents`, `componentQtyBase`, `packageBlockingComponent` (Tasks 1–2).
- Produces: `processSaleLeg` params gain an optional `prefetched.packageComponents?: Map<string, PackageComponent[]>`. On a package it falls back to `loadPackageComponents([id], connection)` when the map misses. `SaleLegResult` gains `isPackageItem: boolean`.

- [ ] **Step 1: Write the failing DB test.** Follow `tests/unit/process-sale-leg.test.ts`: `TEST-PKG-*` ids, `withTransaction`, and seed rows directly. Seed a package P with base unit, 2 components A (stock 10, batch cost 40) and B (stock 24, factor-12 "Case" unit used in recipe, batch cost 2.5/pc), and recipe A×1, B×1 case. Assertions:
```ts
const r = await processSaleLeg(conn, { item:{ id:'TEST-PKG-P', name:'Noche Buena', quantity:2, price:999 }, saleId, itemIndex:0, oversellBlock:true });
assert.equal(r.isPackageItem, true);
// stock: A 10-2=8, B 24-24=0, P untouched at 0
// one sale_items row for P, quantity 2, cost_at_sale = 2×(40 + 12×2.5) = 140
// two sale_item_package_components rows: A quantity_base 2, B quantity_base 24, selling_unit_factor 12 on B, cost_at_sale 80 and 60
// stock_movements: one 'sale' row per component, note contains 'Package: Noche Buena'; none for P
// oversell: selling 1 more (B has 0) with oversellBlock:true throws and message contains B's name
// unknown cost: a component with no batch and NULL cost → package line cost_at_sale IS NULL
```
- [ ] **Step 2: Run `npm run test:unit`.** Expected: FAIL.
- [ ] **Step 3: Implement the package branch in `processSaleLeg`.** Resolve the package's base unit as for standard, then follow the spec's *Checkout* section:
  - Insert the package's `sale_items` row, as today but with the summed cost.
  - For each component: run `deductFromBatches(componentId, qtyBase, oversellBlock, conn)` and `resolveCostAtSale(deduction, 1, null, conn) × qtyBase`.
  - For each component: run `updateStockAndRecordMovement(componentId, -qtyBase, 'sale', saleId, 'sale', \`POS Sale: ${saleId} (Package: ${item.name})\`, conn)` and insert a `sale_item_package_components` row (`id = ${itemId}-C${n}`).
  - Do not apply the existing `Batch stock exhausted` swallow to component deductions under oversell-block. A short component must throw.
  - Insert the `sale_items` row FIRST (FK target), then the component rows, then `UPDATE sale_items SET cost_at_sale = ?`. Alternatively, compute the deductions first and insert in one pass. Pick one and keep it single-pass per component.
- [ ] **Step 4: Update checkout's up-front lock.** Before the `FOR UPDATE`, call `loadPackageComponents` for the cart's package ids (read `type` with the ids first, without locking), then union the component ids into `uniqueItemIds` and sort. After the existing unavailable check, also refuse any package whose `packageBlockingComponent(...)` is non-null, using `productUnavailableMessage(componentName)`. Pass the map in `prefetched.packageComponents`.
- [ ] **Step 5: Add a checkout-level case to the test.** One cart with package P ×1 AND component A ×1 sold alone, run through the same lock + leg sequence. Expected: A stock drops by 2 in total.
- [ ] **Step 6: Run `npm run test:unit`.** Expected: process-sale-leg-package, process-sale-leg, checkout-cart-prefetch and concurrent-checkout-deadlock all pass.
- [ ] **Step 7: Commit** `feat(packages): checkout deducts components and snapshots them`.

---

### Task 4: Voids and returns restore components

**Files:**
- Modify: `lib/package-components.ts` (add restore helper)
- Modify: `app/api/pos/void-transaction/route.ts:69-101`
- Modify: `app/api/sales/invoices/[id]/void/route.ts:86-117`
- Modify: `lib/pos/process-return-leg.ts`
- Create: `tests/unit/package-void-return.test.ts` (register in `run.ts`)

**Interfaces:**
- Produces:
```ts
export async function restorePackageComponents(conn: any, params: {
  originalSaleItemId: string;
  ratio: number;                 // returnedQty / soldQty; 1 for a void
  movementType: 'adjustment' | 'return';
  referenceId: string; note: string;
  writeNegativeRowsFor?: string; // the return's sale_items id → also insert negative snapshot rows under it
}): Promise<boolean>;            // false when the line has no snapshot rows (not a package line)
```

- [ ] **Step 1: Write failing DB tests:**
  - Sell package P ×2 through `processSaleLeg`, then edit the recipe: delete A from it and add C. Void through the same SQL the void route runs: call the route's restore loop or the helper directly. Expected: A +2, B +24, C unchanged, P unchanged.
  - Sell ×2, then return 1 via `processReturnLeg`. Expected: A +1, B +12. Two negative `sale_item_package_components` rows sit under the return's `sale_items` id (quantity_base −1, −12). The return's `sale_items` row carries the original line's `cost_at_sale`.
  - Return quantity 0.5 of a package line → throws "whole packages".
- [ ] **Step 2: Run `npm run test:unit`.** Expected: FAIL.
- [ ] **Step 3: Implement `restorePackageComponents`.** It restores `quantity_base × ratio` per snapshot row via `updateStockAndRecordMovement`.
- [ ] **Step 4: Wire the POS void route.** It already selects `sale_items` per sale, so add `id` to the SELECT. For each line, call `restorePackageComponents({ originalSaleItemId: id, ratio: 1, ... })`. When it returns `true`, skip the product's own restore.
- [ ] **Step 5: Wire the invoice void.** `sales_invoice_items` has no link to `sale_items`. When `linkedSale` exists, select that sale's `sale_items` ids and restore their package snapshots. Then skip any `sales_invoice_items` row whose product is a package (`assertNoPackages` cannot be used here; check `type` via one query). Back-office invoices without a linked sale cannot contain packages (Task 7 refuses them).
- [ ] **Step 6: Wire `processReturnLeg`.** Add `id` to the original-line SELECT. If that line has snapshot rows: require `Number.isInteger(returnedQty)` (message `"Packages can only be returned as whole packages."`). Call the helper with `ratio = returnedQty / originalLine.quantity` and `writeNegativeRowsFor: saleItemId`, and skip the product's own stock restore.
- [ ] **Step 7: Run `npm run test:unit`.** Expected: the new test plus process-return-leg pass.
- [ ] **Step 8: Commit** `feat(packages): voids and returns restore recorded components`.

---

### Task 5: Product read paths + POS cart guard

**Files:**
- Modify: `lib/package-components.ts` (add attach helper)
- Modify: `src/infrastructure/repositories/MySqlProductRepository.ts:184-220` (after selling units attach)
- Modify: `app/(app)/products/actions.ts:getProducts` (same place it attaches selling units)
- Modify: `app/(app)/pos/pos-content/use-pos.ts:851`
- Modify: `tests/unit/package-components.test.ts`

**Interfaces:**
- Produces:
```ts
export function applyPackageData(product: any, components: PackageComponent[]): void;
// sets product.packageComponents = components (serialisable subset), product.stock = packageAvailableQty,
// product.packageBlockedBy = packageBlockingComponent, product.packageCost = packageComponentCostSum
```
POS product objects for packages carry `type: 'package'`, `packageComponents`, `packageBlockedBy: string | null`, and a derived `stock`.

- [ ] **Step 1: Add a test** in `package-components.test.ts`. Run `applyPackageData` on `{ type:'package', stock:0, availability:'Available' }` with components (stocks 10 and 5, cheese Unavailable). Expected: `stock === 5`, `packageBlockedBy === 'Cheese'`, and `availability` still `'Available'` (never overwritten, or the edit form would save it back).
- [ ] **Step 2: Run `npm run test:unit`.** Expected: FAIL.
- [ ] **Step 3: Implement `applyPackageData`.** Call it in both read paths: collect package ids from the page of products, run ONE `loadPackageComponents` call, then apply.
- [ ] **Step 4: Extend the POS guard.** In `handleAddItem`, after the existing availability check, add `if (product?.type === 'package' && product.packageBlockedBy)`. It shows the same toast with `productUnavailableMessage(product.packageBlockedBy)`. Confirm the mixed-cart guard at `use-pos.ts:873-874` treats `package` as goods (it maps non-service → standard, so no change is expected). Note the result in the commit.
- [ ] **Step 5: Run `npm run test:unit` and `npm run typecheck`.** Expected: no new type errors versus the red baseline (compare error count before and after).
- [ ] **Step 6: Commit** `feat(packages): derived availability on both product read paths + POS guard`.

---

### Task 6: Back office — create, edit, delete packages

**Files:**
- Modify: `app/(app)/products/add-product/product-schema.ts` and `app/(app)/products/edit-product/product-schema.ts` (add a `package` branch to the discriminated union)
- Create: `app/(app)/products/package-contents-tab.tsx` (shared by both dialogs)
- Modify: `app/(app)/products/add-product/add-product-dialog.tsx` and `app/(app)/products/edit-product/edit-product-dialog.tsx` (type toggle + tabs)
- Modify: `app/(app)/products/actions.ts` (`addProduct`, `updateProduct`, `deleteProduct`)
- Modify: `app/(app)/products/bulk-price-update/actions.ts`, `app/(app)/inventory/pricing/` product query (exclude `type = 'package'`)
- Test: `tests/unit/package-components.test.ts` (schema cases), E2E in Task 9

**Interfaces:**
- Consumes: `validatePackageRecipe`, `loadPackageComponents`, `packageComponentCostSum`.
- Produces: form field `packageComponents: { componentProductId: string; sellingUnitId: string; quantity: number }[]` on `itemType: 'package'`.

- [ ] **Step 1: Add schema tests.** A `package` payload with an empty `packageComponents` fails. One with `stock: 5` fails (stock pinned to `z.literal(0)` as for services). A valid one passes and requires `warehouse`.
- [ ] **Step 2: Run, expect FAIL. Then add `packageProductSchema`** mirroring `serviceProductSchema`:
  - `stock`/`reorderPoint` are `z.literal(0)`.
  - `sellingUnits`, `supplierMappings`, `isPerishable`, `additionalWarehouses` and `parentId` are `z.undefined()`.
  - `warehouse` is required, and `cost` is `z.undefined()`.
  - `packageComponents` is `.min(1)`.
- [ ] **Step 3: Build the Package Contents tab.** Add a third `Package` toggle next to Standard/Service. When it is chosen, show tabs Basic Info, Package Contents and Loyalty.
  - Header hint: *"Sold as one item; each component's stock is deducted when it sells."*
  - The tab has a product search (`lib/product-search.ts`) filtered to `type = 'standard'` and the form's warehouse, a selling-unit select (the component's units), quantity, remove, and a read-only **Cost** = `packageComponentCostSum`.
  - Follow the Selling Units tab's styling.
- [ ] **Step 4: Server side.**
  - In `addProduct`/`updateProduct`, when `itemType === 'package'`: load the submitted components' product rows, run `validatePackageRecipe` (returns `{ success:false, error }` on a message), and write `type='package'`, `stock=0`, `cost=NULL`.
  - Write the base selling unit via `writeSellingUnits` with the typed price/barcode and `baseCost = null`.
  - Replace the `product_package_components` rows wholesale, inside the same transaction.
  - `updateProduct`: if the stored type differs from the submitted type and `SELECT 1 FROM sale_items WHERE product_id = ? LIMIT 1` hits, return the error `"This product already has sales; its type can no longer be changed."`.
  - `deleteProduct`: if the product appears as `component_product_id`, return the error `"Used in package(s): <names>. Remove it from those packages first."`.
- [ ] **Step 5: Exclude packages** from the bulk price update and the `/inventory/pricing` product queries (`AND p.type <> 'package'`).
- [ ] **Step 6: Run `npm run test:unit` and `npm run typecheck`. Then run `npm run dev`** and create a package by hand. Expected: it saves, reopens with its components, and the Cost shows the sum.
- [ ] **Step 7: Commit** `feat(packages): create/edit packages in the product form`.

---

### Task 7: Refuse packages everywhere else

**Files (modify each entry point; one `assertNoPackages` call before any write, on the payload's product ids):**
- `PACKAGE_SALES_REFUSAL`: `app/api/sales/orders/route.ts` (POST), `app/api/sales/orders/[id]/route.ts` (PUT), `app/api/sales/orders/[id]/deliver/route.ts`, `app/api/sales/invoices/route.ts` (POST), `app/api/sales/transactions/route.ts` (POST), `app/api/sales/exchanges/route.ts` (beside its existing `isService` refusal, line ~114).
- `PACKAGE_STOCK_REFUSAL`: `lib/purchase-actions.ts` (`processPurchaseOrderCreation`, `processPurchaseOrderReceipt`), `app/api/stock-adjustments/route.ts` (beside its `isService` check, line ~94), `app/api/inventory/adjust/bulk/route.ts`, `src/core/inventory/application/CompleteStockCountUseCase.ts`, `src/infrastructure/services/TransferStockService.ts`, `lib/bad-order-actions.ts` (`processBadOrderCreation`), `app/(app)/inventory/repackaging/actions.ts` (each exported mutation).
- Test: `tests/unit/package-refusals.test.ts` (register in `run.ts`)

**Interfaces:** Consumes `assertNoPackages`, `PACKAGE_SALES_REFUSAL` and `PACKAGE_STOCK_REFUSAL` from Task 2. Each route returns HTTP 400 `{ success:false, error: message }`, in the shape that route already uses for errors.

- [ ] **Step 1: Write the failing DB test.** Seed a package. Call `assertNoPackages([pkgId, stdId], PACKAGE_STOCK_REFUSAL)`. Expected: rejects with that exact message. With `[stdId]` it resolves. Then call `processBadOrderCreation` and `processPurchaseOrderCreation` with the package. Expected: both reject or return the refusal and write no rows (count `bad_orders` / `purchase_orders` before and after).
- [ ] **Step 2: Run, expect FAIL. Add the guard to every listed entry point.**
- [ ] **Step 3: Run `npm run test:unit` and `npm run typecheck`.** Expected: PASS and no new type errors.
- [ ] **Step 4: Commit** `feat(packages): refuse packages outside POS selling`.

---

### Task 8: Stock-planning reports count component consumption

**Files:**
- Modify: `lib/package-components.ts` (SQL fragment)
- Modify: `app/api/reports/velocity/route.ts:47-62`, `app/api/reports/stock-sales/route.ts:81-91`, `app/api/reports/out-of-stock/route.ts:52-58`, `app/api/products/[id]/sales-history/route.ts:31-41`
- Test: `tests/unit/package-report-consumption.test.ts` (register in `run.ts`)

**Interfaces:**
- Produces:
```ts
// One row per component consumed on a POS sale/return line; quantity_base is signed.
// `where` is the same POS condition list the caller uses for sale_items (aliases si / st).
export function packageComponentLinesSql(where: string): string;
// → SELECT pc.component_product_id AS product_id, pc.quantity_base AS base_qty, st.created_at AS sold_at
//     FROM sale_item_package_components pc
//     JOIN sale_items si ON si.id = pc.sale_item_id
//     JOIN sales_transactions st ON si.sale_id = st.id
//    WHERE ${where}
```
- [ ] **Step 1: Write the failing DB test.** Sell package P ×2 (A×1 per package) and return 1. Run the velocity and stock-sales `soldLines` SQL, then the sales-history query for A.
  - Expected: A's net base quantity is 1.
  - Expected: A's out-of-stock `lastSold` equals the sale's `created_at`.
  - Expected: P never appears (filtered by `p.type = 'standard'`).
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Wire each report.** Add a `UNION ALL` branch built from `packageComponentLinesSql` with the caller's existing POS date conditions and params:
  - Map columns to the caller's shape. Velocity: `base_qty`, `0 AS revenue`. Stock-sales: `quantity = base_qty`, `selling_unit_factor = 1`, `price = 0`.
  - Out-of-stock: add a third `COALESCE(MAX(...))` term to `GREATEST` using `quantity_base > 0`.
  - Sales-history: sum it into the per-day units with the same status filter.
  - Push the date params a second time for the extra branch.
- [ ] **Step 4: Run `npm run test:unit`.** Expected: PASS, including the existing report tests (gross-profit, backoffice-sales-in-reports).
- [ ] **Step 5: Commit** `feat(packages): stock-planning reports include component consumption`.

---

### Task 9: Inventory badge + end-to-end

**Files:**
- Modify: `app/(app)/inventory/use-stock-status.ts`, `app/(app)/inventory/ProductRowActions.tsx`, `app/(app)/inventory/condensed-product-row/CondensedProductRow.tsx`, `app/(app)/inventory/ProductCard.tsx` (same places they branch on `service`)
- Create: `tests/e2e/package-products.spec.ts`

- [ ] **Step 1: Inventory UI.** Show a **Package** badge and the derived stock. Hide the stock-adjust, transfer and repack actions for packages, exactly as each file already does for `service`.
- [ ] **Step 2: Write the E2E test**, following `tests/e2e/inventory-selling-units.spec.ts` for login and product setup:
  1. Create two standard products (stock 10 and 5) and a package of both at ₱999.
  2. At `/pos`, scan the package barcode and complete a cash sale. Expected: the receipt or cart shows one line, *Noche Buena ₱999.00*.
  3. Expected in Inventory: component stocks are 9 and 4, and the package shows 4 available.
  4. Void the sale from POS. Expected: stocks are back to 10 and 5.
  5. Mark component 2 Unavailable and scan the package. Expected: the toast names component 2.
- [ ] **Step 3: Run `npx playwright test tests/e2e/package-products.spec.ts`.** Expected: PASS. If the run fails on an unrelated pre-existing flake, re-run once and report both outcomes.
- [ ] **Step 4: Commit** `test(packages): e2e create → sell → void → unavailable`.
