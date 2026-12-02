# Package Assembly Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A package can carry its own (wrapped) stock built by Assemble/Disassemble, sells from that stock first and falls back to counter assembly from components, and voids/returns restore both parts.

**Architecture:** `products.stock` on a package now means *wrapped* stock, backed by real `inventory_batches` rows created at assembly. Selling splits a line into `fromStock` + `fromComponents`. The package's own part is recorded as one extra `sale_item_package_components` row whose `component_product_id` is the package itself, so the existing snapshot-driven void/return code restores both parts. Assembly history lives in two new log tables.

**Tech Stack:** Next.js 16 server actions / route handlers, raw `mysql2/promise`, `tsx` unit tests (`npm run test:unit`), Playwright E2E.

**Spec:** `docs/superpowers/specs/2026-12-02-package-assembly-design.md` (builds on `2026-12-01-package-products-design.md` and the code already on branch `feature/package-products`).

## Global Constraints

- Work on branch `feature/package-products`. The earlier package work is committed there; do not rebase it.
- `lib/package-components.ts` stays PURE and client-safe (never imports lib/mysql); DB code goes in `lib/package-components-db.ts` or the new `lib/package-assembly.ts` (server-only).
- Available to sell = `wrapped stock + packageAvailableQty(components)`, where wrapped = `products.stock` of the package, floored at 0 for display.
- Sale split: `fromStock = min(Q, max(W, 0))` (W = wrapped stock read under the checkout's existing up-front `FOR UPDATE`); `fromComponents = Q − fromStock`.
- Packages are sold in whole numbers only (checkout already refuses fractions).
- `cost_at_sale` stays PER SELLING UNIT, and NULL (never 0) when unknown. A wrapped batch whose cost is unknown is written at `unit_cost = 0` with `source_type = 'adjustment'`, which `deductFromBatches` already reads as "cost unknown".
- Snapshot rows: `quantity_base` and `cost_at_sale` are LINE TOTALS, signed (returns negative). The package's own part uses `component_product_id = <the package's own id>`.
- Voids/returns decide "is a package line" ONLY by the presence of snapshot rows.
- Checkout locks all product ids up front in ONE id-ordered `FOR UPDATE`; assembly must lock the package id and every component id the same way (one id-ordered statement) before any stock write.
- Component availability: a package whose own `availability` is Unavailable is always blocked. A component being Unavailable blocks only the part sold from components (the wrapped part may sell).
- Refusals that STAY: PO, transfers, repackaging/break-pack, bad orders, back-office sales, exchanges (`PACKAGE_STOCK_REFUSAL` / `PACKAGE_SALES_REFUSAL` unchanged).
- Refusals that GO: stock adjustment (single + bulk), stock-count creation and completion.
- Low-stock / out-of-stock lists keep excluding packages.
- A package's `products.cost` stays NULL.
- Unit tests: never `process.exit(0)`; register each new test file in `tests/unit/run.ts`. `npm run typecheck` baseline is 11 errors, none in touched files; `npm run build` must pass (client/server import boundary).
- Never stage `.claude/settings.json`, `scripts/sql/`, `t.pdf`, `the`, or any file you did not change. Commit trailer: `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Edit Product must not wipe wrapped stock**: `updateProduct` currently forces a package's `stock = 0`; with wrapped stock that erases real inventory on every rename. Pinned in Task 6.
2. **Partial void/return of a line that was part-wrapped, part-counter**: a return of 1 of 3 restores proportionally to BOTH parts (package own stock and components); a later void restores the remainder, no more. Pinned in Task 4.
3. **Concurrent assemble vs. a sale of the same component**: id-ordered locking, no deadlock, no lost stock. Pinned in Task 2.
4. **Disassemble a batch that has no assembly log** (stock arrived via adjustment/count): components come back at current `products.cost`, never at a wrong cost. Pinned in Task 2.
5. **Package edited to a new recipe after assembly**: disassemble returns the recipe it was ASSEMBLED with (from the log), not the current recipe. Pinned in Task 2.

---

### Task 1: Schema, stock-movement option, pure helpers

**Files:**
- Create: `scripts/migrations/162_package_assembly.ts`; modify `scripts/migrations/index.ts` (register after 161)
- Modify: `lib/stock-movements.ts` (`updateStockAndRecordMovement`), `lib/package-components.ts`
- Test: `tests/unit/package-components.test.ts`; DB check in `tests/unit/package-assembly-schema.test.ts` (register)

**Interfaces:**
- Produces (migration): tables `package_assembly_logs` (id VARCHAR(64) PK, package_product_id, direction ENUM('assemble','disassemble'), quantity DECIMAL(12,4), unit_cost DECIMAL(14,4) NULL, batch_id VARCHAR(64) NULL, notes TEXT NULL, created_by VARCHAR(64) NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, KEY on package_product_id+created_at) and `package_assembly_log_components` (id VARCHAR(64) PK, log_id, component_product_id, component_name, quantity_base DECIMAL(12,4) (whole log, signed positive), cost DECIMAL(14,4) NULL (whole-log line total), KEY on log_id). Match id column types/collations to `products.id` as migration 160 did; FK `log_id` → `package_assembly_logs(id)` ON DELETE CASCADE only.
- Produces (stock-movements): `updateStockAndRecordMovement(..., unitCostOverride?: number | null, options?: { skipBatchSync?: boolean })`. With `skipBatchSync: true` the function skips the whole "BATCH COSTING: Sync Batch quantities" block for BOTH signs (the caller already deducted via `deductFromBatches` or created the batch itself). Default behaviour is unchanged.
- Produces (pure): in `lib/package-components.ts`
  - `splitPackageSale(qty: number, wrappedStock: number): { fromStock: number; fromComponents: number }`
  - `packageSellableQty(wrappedStock: number, components: PackageComponent[]): number` = `max(wrapped,0) + packageAvailableQty(components)`
  - `applyPackageData(product, components)` changes: `product.packageWrappedStock = Number(product.stock) || 0` (stored), `product.packageDerivedStock = packageAvailableQty(components)`, `product.stock = packageSellableQty(wrapped, components)`, `packageBlockedBy` unchanged. `availability` still never written.
  - `packageSaleBlockedBy(product: { packageWrappedStock: number; packageBlockedBy: string | null }, qty: number): string | null`: returns the blocking component name only when `splitPackageSale(qty, wrapped).fromComponents > 0`, else null.

- [ ] **Step 1: Failing tests** in `package-components.test.ts`:
```ts
assert.deepEqual(splitPackageSale(5, 3), { fromStock: 3, fromComponents: 2 });
assert.deepEqual(splitPackageSale(2, 10), { fromStock: 2, fromComponents: 0 });
assert.deepEqual(splitPackageSale(4, 0), { fromStock: 0, fromComponents: 4 });
assert.deepEqual(splitPackageSale(4, -2), { fromStock: 0, fromComponents: 4 }); // negative wrapped never adds
assert.equal(packageSellableQty(18, [cheese5, spaghetti10]), 23);
assert.equal(packageSellableQty(-3, [cheese5]), 5);
// applyPackageData: stored stock 18, derived 5 → stock 23, wrapped 18, derived 5, availability untouched
assert.equal(packageSaleBlockedBy({ packageWrappedStock: 18, packageBlockedBy: 'Cheese' }, 2), null);
assert.equal(packageSaleBlockedBy({ packageWrappedStock: 1, packageBlockedBy: 'Cheese' }, 2), 'Cheese');
```
Update the existing `applyPackageData` assertions that expected `stock === derived`.
- [ ] **Step 2: Run `timeout 600 npm run test:unit`** → the new assertions FAIL.
- [ ] **Step 3: Implement the pure helpers** as specified above.
- [ ] **Step 4: Write migration 162** (idempotent via INFORMATION_SCHEMA, `down()` drops both tables). Add `skipBatchSync` to `updateStockAndRecordMovement` as the 10th parameter `options`.
- [ ] **Step 5: Schema test** `package-assembly-schema.test.ts`: both tables exist with the columns above; `updateStockAndRecordMovement(..., 'adjustment', ..., { skipBatchSync: true })` for +N creates NO `inventory_batches` row and for −N consumes none (inside `withTransaction`, rolled back).
- [ ] **Step 6: `npm run migrate`** (use a timeout; confirm the ✅ line), run the full unit suite, typecheck.
- [ ] **Step 7: Commit** `feat(packages): assembly schema (migration 162), sellable-quantity helpers`.

---

### Task 2: Assemble / Disassemble service

**Files:**
- Create: `lib/package-assembly.ts` (server-only), `app/(app)/products/package-assembly-actions.ts` (`'use server'`)
- Test: `tests/unit/package-assembly.test.ts` (register)

**Interfaces:**
- Consumes: Task 1 tables/helpers; `loadPackageComponents`, `componentQtyBase` (pure), `deductFromBatches`, `resolveCostAtSale` (`lib/selling-unit-cost`), `updateStockAndRecordMovement`.
- Produces:
```ts
export interface AssemblyResult { logId: string; quantity: number; unitCost: number | null; }
export async function assemblePackage(conn: mysql.PoolConnection, p: { packageId: string; quantity: number; userId: string; notes?: string }): Promise<AssemblyResult>;
export async function disassemblePackage(conn: mysql.PoolConnection, p: { packageId: string; quantity: number; userId: string; notes?: string }): Promise<AssemblyResult>;
export async function getAssemblyHistory(packageId: string, limit?: number): Promise<AssemblyLogRow[]>;
// server actions (return { success: true, ... } | { success: false, error }):
export async function assemblePackageAction(packageId: string, quantity: number, notes?: string): Promise<...>;
export async function disassemblePackageAction(packageId: string, quantity: number, notes?: string): Promise<...>;
export async function getPackageAssemblyHistoryAction(packageId: string): Promise<AssemblyLogRow[]>;
```
- Behaviour pinned by the spec:
  - **assemble**: whole positive `quantity` only. Lock the package id + every component id in ONE id-ordered `SELECT id FROM products WHERE id IN (...) ORDER BY id FOR UPDATE` before any write. Refuse (nothing written) when the package is not `type='package'`, the recipe is empty/orphaned/Unavailable (`packageBlockingComponent`), or any component is short: error names the component. For each component: `deductFromBatches(component, qtyBase, true, conn)` for cost, then `updateStockAndRecordMovement(component, -qtyBase, 'adjustment', logId, 'adjustment', "Assembled into <package>", conn, undefined, undefined, { skipBatchSync: true })`. Package unit cost = Σ component line costs ÷ quantity, NULL if any unknown. Then `updateStockAndRecordMovement(packageId, +quantity, 'adjustment', logId, 'adjustment', "Assembled", conn, undefined, unitCostOrNull)` (batch auto-created; unknown cost → the default 0 batch, read later as unknown). Capture that batch's id into `package_assembly_logs.batch_id`. Write the log + one `package_assembly_log_components` row per component.
  - **disassemble**: whole positive `quantity` ≤ wrapped stock, else refuse. Same id-ordered lock. Consume the package's batches FIFO via `deductFromBatches(packageId, quantity, true, conn)`; for each consumed split whose `batchId` matches a `package_assembly_logs.batch_id`, return the components of THAT log (its recorded component rows scaled by `splitQty / log.quantity`) at the recorded per-unit cost (`cost / quantity_base`); for any split with no matching log, return the CURRENT recipe's components at the component's current `products.cost` (no cost override). Component stock goes back with `updateStockAndRecordMovement(component, +qty, 'adjustment', ..., unitCostOverride)` (creates a batch). The package side uses `updateStockAndRecordMovement(packageId, -quantity, 'adjustment', ..., { skipBatchSync: true })`. Write a `disassemble` log row.
  - Actions: require nothing beyond what the other product actions require (follow `app/(app)/products/actions.ts` for user id and error shape); wrap in `withTransaction`; return the error message for a refusal (`ProductSaveError`-style), never throw to the client.

- [ ] **Step 1: Failing DB tests** (`TEST-PKGASM-*` ids, `withTransaction` + rollback like `process-sale-leg-package.test.ts`). Seed package P (recipe A×1, B×1 case of 12) with components having costed batches (A 40/pc, B 2.5/pc). Assertions:
```ts
// assemble 2: A stock −2, B −24; P stock +2; one 'adjustment' movement per component and one for P;
// P gets ONE new batch: quantity_in 2, unit_cost 70 (40 + 12×2.5), source_type 'adjustment';
// log row: direction 'assemble', quantity 2, unit_cost 70, batch_id = that batch; two component log rows (cost 80, 60)
// short component → throws, message contains the component name, NOTHING written (stock/batches/logs unchanged)
// Unavailable component → refused; empty recipe → refused; quantity 0 / 1.5 / −1 → refused
// unknown component cost → package batch unit_cost 0 source 'adjustment'; log unit_cost NULL
// disassemble 1 after assemble 2: P −1 (FIFO on its batch), A +1 and B +12 restored AT 40 and 2.5 (new component batches with those unit_cost)
// recipe edited between assemble and disassemble (A removed, C added): disassemble still returns A and B, never C
// disassemble when the batch has no log (P stock created by a plain adjustment +3): components return at products.cost, no override
// disassemble more than wrapped stock → refused, nothing written
// concurrency: two connections — assemble on one, a deduct of component A on the other — both commit without deadlock (id-ordered lock), final stocks correct
```
- [ ] **Step 2: Run** → FAIL (module missing).
- [ ] **Step 3: Implement `lib/package-assembly.ts`** per the behaviour above.
- [ ] **Step 4: Implement the three server actions** in `package-assembly-actions.ts`.
- [ ] **Step 5: Run the new test, then the full unit suite, typecheck, and `npm run build`.**
- [ ] **Step 6: Commit** `feat(packages): assemble/disassemble service + actions`.

---

### Task 3: Checkout sells wrapped stock first

**Files:**
- Modify: `lib/pos/process-sale-leg.ts` (package branch + `sellPackageComponents`), `lib/pos/checkout-cart-lock.ts` (guard), `app/api/pos/checkout/route.ts` only if the prefetched wrapped stock needs plumbing
- Test: `tests/unit/process-sale-leg-package.test.ts` (extend), `tests/unit/checkout-cart-prefetch.test.ts` / the lockCartProducts tests in `process-sale-leg-package.test.ts`

**Interfaces:**
- Consumes: Task 1 `splitPackageSale`, `packageSaleBlockedBy`.
- Produces: the package sale writes, for line quantity Q (base units of the package; selling-unit factor for a package is always 1):
  1. `fromStock` part (if > 0): `deductFromBatches(packageId, fromStock, oversellBlock, conn)` → cost; `updateStockAndRecordMovement(packageId, -fromStock, 'sale', saleId, 'sale', "POS Sale: <saleId> (wrapped Package: <name>)", conn, undefined, undefined, { skipBatchSync: true })`; ONE snapshot row `id = ${itemId}-C0`, `component_product_id = packageId`, `component_product_name = <package name>`, `selling_unit_id/name` = the package base unit, `selling_unit_factor = 1`, `quantity_base = fromStock`, `cost_at_sale = per-unit-cost × fromStock` (NULL when unknown), `batch_source` = the splits JSON.
  2. `fromComponents` part (if > 0): exactly today's component deduction for `fromComponents` packages. The existing no-recipe / blocking / whole-quantity / qtyBase>0 checks apply ONLY to this part. Existing snapshot ids `-C1…` are unchanged.
  3. `sale_items.cost_at_sale` (per unit) = (fromStock cost + component costs) ÷ line quantity; NULL if any part is NULL.
  - `lockCartProducts` guard changes: the package-level blocking check becomes `packageSaleBlockedBy({ packageWrappedStock: <locked row stock>, packageBlockedBy: packageBlockingComponent(components) }, qty)` — a component being Unavailable blocks only when the line needs the counter part. An empty-recipe package is refused only when `fromComponents > 0`. The "changed since it was added" and own-availability checks are unchanged. The wrapped stock is read from the locked product row the guard already selects (`p.stock`), never from the client.

- [ ] **Step 1: Failing tests** (extend the existing package sale test file): P with wrapped stock 3 (a batch of 3 at unit_cost 70, source 'adjustment' from a real `assemblePackage` call or a seeded batch) and components A/B in stock.
```ts
// sell 2 (all wrapped): P stock 3→1; A,B untouched; one snapshot row C0 (own part, quantity_base 2), none for A/B; cost_at_sale 70 per unit; movement note contains 'wrapped'
// sell 5 (3 wrapped + 2 counter): P 3→0; A −2, B −24; snapshot rows C0 (qty 3) + C1/C2; line cost = (3×70 + 2×70)/5
// wrapped stock 0 → identical to today's behaviour (no C0 row)
// wrapped batch cost unknown (0, source 'adjustment') → line cost_at_sale NULL
// guard: component Unavailable + sell 2 with wrapped 3 → allowed; sell 4 with wrapped 3 → refused with productUnavailable and the component's name; own availability Unavailable → refused regardless
// empty recipe + wrapped 5: sell 5 allowed, sell 6 refused
// oversell-blocked with wrapped batch exhausted mid-line throws 'Batch stock exhausted' naming the package
// a cart with NO package makes the same 3 queries as before (existing assertion still passes)
```
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** the split inside `sellPackageComponents` (rename it `sellPackage` if clearer; update the single caller) and the guard change in `checkout-cart-lock.ts`.
- [ ] **Step 4: Run `process-sale-leg-package`, `package-components`, `checkout-cart-prefetch`, `concurrent-checkout-deadlock`, `product-availability`, then the full unit suite and typecheck.**
- [ ] **Step 5: Commit** `feat(packages): sell wrapped package stock first, counter-assemble the rest`.

---

### Task 4: Void and return restore the package's own part; reports ignore it

**Files:**
- Modify: `lib/package-components-db.ts` (`restorePackageComponents`), `lib/package-components.ts` (`packageComponentLinesSql`), `lib/cost-of-sale.ts` (snapshot fallback)
- Test: `tests/unit/package-void-return.test.ts` (extend), `tests/unit/package-report-consumption.test.ts` (extend), `tests/unit/package-cost-fallback.test.ts` (extend)

**Interfaces:**
- `restorePackageComponents`: a snapshot row whose `component_product_id` equals the package (own part) restores with `updateStockAndRecordMovement(packageId, +qty×ratio, movementType, referenceId, movementType, note, conn, undefined, unitCostOverride, { skipBatchSync: false })` where `unitCostOverride = cost_at_sale / quantity_base` when `cost_at_sale` is not NULL, else undefined. (The positive 'adjustment'/'return' path auto-creates the batch at that cost, so a returned wrapped package re-enters stock at the cost it left.) The package's own row is identified as `component_product_id === the product_id of the snapshot's parent sale_items row`; do not rely on the product's current type. Negative return rows copy the own row like any other (already generic).
- `packageComponentLinesSql(where)`: add `AND pc.component_product_id <> si.product_id` so the four stock-planning reports never count the package's own part as component consumption.
- `lib/cost-of-sale.ts` fallback subquery (added in the final-fix wave): the own row's `cost_at_sale` participates like any other row's; confirm it does not double count (own row `cp.cost` is NULL, so `COALESCE(pc.cost_at_sale, cp.cost*qty)` contributes NULL→ignored when the cost is unknown, which understates). Make an UNKNOWN own-part cost make the whole fallback sum NULL-aware the same way the write side does, or exclude the own row from the fallback and leave the line NULL; pick the one that keeps "unknown stays unknown, a later cost heals it" true, and say which in the report.

- [ ] **Step 1: Failing tests:**
```ts
// void of a part-wrapped sale (sold 5 = 3 wrapped + 2 counter): P +3 (batch at 70), A +2, B +24; movement type 'adjustment'
// return 1 of the 5: restore ratio 0.2 of EACH snapshot row (P +0.6?) — packages are whole: a return of quantity 1 of 5 must restore whole units:
//   the own part restores floor-allocated first? RULE: returns restore the OWN part first up to its remaining quantity, then the counter part. Return 1 → P +1, components untouched; return 4 more → P +2 (own total 3), A +2, B +24.
// then void after return 1: restores only what is still out (P +2, A +2, B +24)
// a restored own part creates a package batch at the original per-unit cost (70), not 0
// the four reports do not count the package's own snapshot row (package-report-consumption: velocity/stock-sales/out-of-stock/sales-history for component A unchanged by the own row)
// cost fallback: sale with own part at unknown cost → line stays NULL-costed, heals when known (extend package-cost-fallback.test)
```
Note the return rule above is a ruling for this task: a returned package unit goes back to wrapped stock first (it is physically a finished basket), then components.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** the three changes. For the return ordering, `processReturnLeg` computes per-row restore amounts: own part gets `min(returnedQty, ownRemaining)` where `ownRemaining` = original own `quantity_base` minus what earlier negative own rows already returned; the counter parts get the rest via the existing ratio logic over the remaining quantity. Negative snapshot rows record exactly what was restored.
- [ ] **Step 4: Run the three extended test files, `package-product-actions`, `process-return-leg`, `refund-amount`, the full suite, typecheck.**
- [ ] **Step 5: Commit** `feat(packages): void/return restore wrapped stock; reports skip the package's own part`.

---

### Task 5: Relax the stock refusals; Edit Product keeps wrapped stock

**Files:**
- Modify: `app/(app)/inventory/history/actions.ts` (`adjustStock`), `app/api/stock-adjustments/route.ts`, `app/api/inventory/adjust/bulk/route.ts`, `app/api/inventory/stock-counts/route.ts` (creation filter), `app/api/inventory/stock-counts/[id]/complete/route.ts`, `src/core/inventory/application/CompleteStockCountUseCase.ts`, `app/(app)/products/actions.ts` (`updateProduct` package branch + retype guard), `app/(app)/inventory/bulk-adjustment/use-bulk-adjustment.ts` (picker allows packages again)
- Test: `tests/unit/package-refusals.test.ts` (flip the adjustment/count cases), `tests/unit/package-product-actions.test.ts` (edit keeps stock)

**Interfaces:** removes the `assertNoPackages(..., PACKAGE_STOCK_REFUSAL)` calls at the five sites named above (keep every other refusal). `updateProduct`: for a package target, `productData.stock = existing.stock` (never the form's value, never 0), `reorder_point`, `cost = NULL`, `is_perishable = 0` as today. Retype guard: package→standard/service is refused with `"This package still has wrapped stock. Disassemble it first."` when `existing.stock != 0`; the existing "stocked product can't become a package" guard stays.

- [ ] **Step 1: Failing tests:**
```ts
// package-product-actions: package with stored stock 7 → updateProduct (rename, price change) keeps stock 7 and writes NO package stock movement
// package with stock 7 → retype to standard refused with the exact message above; with stock 0 and no sales it still works
// package-refusals: adjustStock / stock-adjustments / adjust-bulk / stock-count complete now ACCEPT a package (stock changes, 'adjustment' movement, batch created for + / FIFO for −), while PO, transfers, bad orders, repackaging, break-pack, exchanges, back-office sales STILL refuse with the exact messages
// stock-count creation includes a package and completion adjusts its wrapped stock
```
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** by deleting the guards and changing the `updateProduct` branch. Remove the now-unused `PACKAGE_STOCK_REFUSAL` imports only where nothing else uses them.
- [ ] **Step 4: Run `package-refusals`, `package-product-actions`, the full suite, typecheck, build.**
- [ ] **Step 5: Commit** `feat(packages): allow stock adjustments/counts on wrapped stock; edits keep it`.

---

### Task 6: UI — Assemble/Disassemble, availability split, POS guard, history

**Files:**
- Create: `app/(app)/products/package-assembly-dialog.tsx` (one dialog, mode `assemble | disassemble`), `app/(app)/products/package-assembly-history.tsx`
- Modify: `app/(app)/inventory/ProductRowActions.tsx` (Adjust/Count back on for packages; Assemble/Disassemble added; Transfer, Set Expiration, repack stay hidden), the inventory views that show the badge (`ProductCard.tsx`, `CondensedProductRow.tsx`, `ProductTableRowGroup.tsx`, `use-stock-status.ts`) to show `"Available: N (W wrapped + D from components)"`, `app/(app)/products/view-product/view-product-dialog.tsx` (history section for packages), `app/(app)/pos/pos-content/use-pos.ts` (guard), `hooks/use-api.ts` (`mapApiProduct` passes `packageWrappedStock`, `packageDerivedStock`), `lib/types.ts`
- Test: `tests/e2e/package-products.spec.ts` (extend)

**Interfaces:**
- Consumes: Task 2 actions; Task 1 `packageSaleBlockedBy`, `packageSellableQty`.
- `use-pos.ts` `handleAddItem`: replace the `product.packageBlockedBy` check with `packageSaleBlockedBy(product, qtyAfterAdd)` where `qtyAfterAdd` = the cart quantity for that product including this add; the existing toast copy is reused. POS qty limits keep using `product.stock` (now wrapped + derived).
- Dialog: quantity input (raw-string state, whole numbers), a preview table of each component `before → after` (assemble) or `returned qty` (disassemble) computed client-side from `packageComponents` with `componentQtyBase`, the cost per package when known, a submit that calls the action and shows the error text verbatim. Assemble is disabled with a reason when a component is short or Unavailable.
- Inventory: no low/out-of-stock colour when available > 0; the package's neutral outline status from the earlier task stays, the split text is added.

- [ ] **Step 1: Extend the E2E** (follow the current `package-products.spec.ts` helpers): create the package + two standard products (stock 10 / 5), open the package's Assemble dialog from Inventory, assemble 2, assert in the DB: components 8/3, package stock 2, one assembly log row; the Inventory card shows `Available: 4 (2 wrapped + 2 from components)`; sell 1 at POS and assert only the package stock moves (2→1, components 8/3); void and assert 2 and 8/3; mark component 2 Unavailable and assert the package still sells while wrapped stock lasts but is refused when the cart quantity exceeds it, with the toast naming component 2; disassemble 1 and assert components back to 9/4. Assert real DB rows and visible text; do not fake any step. If a step cannot be automated, say which and why.
- [ ] **Step 2: Implement** the dialog, history, action menu, availability text, `mapApiProduct` fields and the POS guard.
- [ ] **Step 3: Run the unit suite, `npm run typecheck`, `npm run build`, then `npx playwright test tests/e2e/package-products.spec.ts` (foreground, long timeout).** The e2e baseline has known pre-existing flakes; re-run once on an unrelated failure and report both outcomes.
- [ ] **Step 4: Commit** `feat(packages): assemble/disassemble UI, availability split, POS guard, history`.
