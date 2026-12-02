# Package Assembly (packages with their own stock) — Design

**Date:** 2026-12-02
**Status:** Draft, pending approval
**Builds on:** `2026-12-01-package-products-design.md` (virtual packages, branch `feature/package-products`)

## Intent

The store wants to **pre-assemble** packages (wrap 20 Noche Buena baskets ahead of the rush) so the
package carries its **own stock**, while keeping the counter flow that already works: when the
pre-wrapped stock runs out, the cashier can still sell a package assembled on the spot from its
components. The user chose **"Assemble + fallback"** on 2026-12-02. This reverses the earlier
"no stock of its own" decision for packages only where noted below.

## Goals

- **Assemble N** packages from the back office: deducts `N × recipe` from each component (FIFO,
  stock movement per component) and adds `N` to the package's own stock as a new
  `inventory_batches` row whose unit cost = the components' FIFO cost per package.
- **Disassemble N**: the reverse — takes `N` from the package's stock (FIFO on its batches) and
  returns each component's quantity (new component batch at the cost the package batch recorded).
- **Selling at POS** takes from the package's own stock first; any quantity beyond it is
  assembled at the counter from components exactly as today. One sale line, one receipt line.
- **Available to sell** = own stock + what the components can still make
  (`products.stock + packageAvailableQty(components)`). POS, Inventory and the Pricing page show
  this; Inventory also shows the split ("18 wrapped + 5 from components").
- **Voids and returns** give back exactly what the sale took — package stock to the package,
  component stock to the components.
- **Pricing module** lists packages **and services**: price and price-level changes apply;
  cost and markup % are not offered for packages (their cost comes from components).

## Non-goals (v1)

- Assembly approvals, assembly from a different warehouse, partial-recipe assembly.
- Selling a wrapped package in a non-base unit.
- Purchase-order receiving, transfers and repackaging of packages (still refused).

## Data

Migration **162**:

- `package_assembly_logs` — id, package_product_id, direction (`assemble` | `disassemble`),
  quantity, unit_cost (NULL when unknown), batch_id (the package batch created / consumed),
  notes, created_by, created_at.
- `package_assembly_log_components` — log_id, component_product_id, component_name,
  quantity_base, cost (line total, NULL when unknown). Disassembly reads the assembly rows it is
  unwinding for cost; when that is ambiguous it uses the package batch's unit cost split by the
  recipe in effect at assembly time (the log rows).

`products.stock` on a package now holds **wrapped** stock and is written only by
assemble / disassemble / sale / void / return / stock adjustment / stock count.

## Selling (checkout)

`processSaleLeg` for a package line of quantity Q, with W = wrapped stock (read under the
existing up-front `FOR UPDATE`, which already includes the package row):

1. `fromStock = min(Q, max(W, 0))` — deducted from the package via `deductFromBatches` +
   `updateStockAndRecordMovement` like a standard product.
2. `fromComponents = Q − fromStock` — assembled at the counter exactly as today (component
   deduction + `sale_item_package_components` snapshot rows).
3. A snapshot row is also written for the package's own part (`component_product_id` = the
   package itself, `quantity_base = fromStock`), so voids and returns restore both parts through
   the one existing snapshot mechanism.
4. `cost_at_sale` (per unit) = (package FIFO cost of `fromStock` + component costs) ÷ Q; NULL rule
   and the snapshot cost fallback from the review fix still apply.

The four stock-planning reports must not count the package's own snapshot row as component
consumption (filter `component_product_id <> sale_items.product_id`); the package's own
sales-history page counts its sale line once, not twice.

## Paths that change from "refuse" to "allow"

| Path | Before | Now |
|---|---|---|
| Stock adjustment (single + bulk) | refused | allowed on wrapped stock (damaged basket, recount) |
| Stock count | refused | allowed (counts wrapped stock) |
| Low-stock / out-of-stock lists | excluded | still excluded (availability is derived; v1) |
| PO, transfers, repackaging, bad orders, back-office sales, exchanges | refused | **still refused** |

## Back office

- Product actions on a package gain **Assemble** and **Disassemble** (dialog: quantity, preview
  of each component's before → after, cost per package). Assemble refuses when a component is
  short (no oversell for assembly) or Unavailable. Disassemble refuses more than wrapped stock.
- Inventory shows the Package badge with "Available: 23 (18 wrapped + 5 from components)".
- **Assembly history** table on the package's view (from `package_assembly_logs`).

## Builder's calls (made by Claude, correct if wrong)

- Assembly writes a real `inventory_batches` row for the package so FIFO cost works for wrapped
  stock the same as any product.
- Wrapped stock is consumed before counter assembly (oldest stock first).
- No approval step for assembly in v1 (repackaging's approval setting is not reused).
- Low-stock alerts keep excluding packages in v1.
- Pricing page: `excludePackages` removed; package rows show price / price-level columns only.
  Services are already included by the code; the local DB simply has none.
