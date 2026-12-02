/**
 * The one place that knows how to cost a SOLD line.
 *
 * A product has ONE stock figure and ONE `products.cost`, both in BASE units.
 * A line item, however, is priced and quantified in its SELLING unit: selling a
 * "Case" of 24 records quantity 1 at the case price, with
 * `selling_unit_factor = 24`. So `quantity * p.cost` costs one case as if it
 * were one bottle, and the profit reports built on it reported a ~96% margin on
 * a product that actually earns ~4%.
 *
 * Two correct sources exist, in order of preference:
 *
 *  1. `cost_at_sale` — the weighted average batch cost captured at sale time by
 *     `lib/pos/process-sale-leg.ts`, already PER SELLING UNIT (it writes
 *     `weightedAvgCost * factor`). Use it as-is; scaling it again double-counts.
 *  2. `p.cost * selling_unit_factor` — the fallback for lines that predate
 *     batch costing, or whose table never had a cost column. `p.cost` is per
 *     BASE unit, so it MUST be scaled.
 *
 * `selling_unit_factor` is NULL on rows written before selling units existed;
 * NULL means the base unit, i.e. factor 1.
 *
 * This mirrors the expression `app/api/reports/fiscal-year/route.ts` already
 * used correctly, which is why that report's profit never showed the bug.
 */

/** A line's selling-unit factor, defaulting to 1 (base unit) when NULL. */
export const factorExpr = (item: string): string =>
  `COALESCE(${item}.selling_unit_factor, 1)`;

/**
 * Derived table: one row per package with the CURRENT cost of ONE package built
 * from its recipe — Σ component products.cost × recipe quantity × unit factor —
 * or `unit_cost` NULL when any recipe row's component cost is unknown (or its
 * product/unit was deleted). Uncorrelated, so MySQL materialises it once.
 */
export const packageRecipeUnitCostTable =
  `(SELECT ppc.package_product_id,` +
  ` CASE WHEN MAX(rc.id IS NULL OR rc.cost IS NULL OR su.id IS NULL) = 1 THEN NULL` +
  ` ELSE SUM(rc.cost * ppc.quantity * su.factor) END AS unit_cost` +
  ` FROM product_package_components ppc` +
  ` LEFT JOIN products rc ON rc.id = ppc.component_product_id` +
  ` LEFT JOIN product_selling_units su ON su.id = ppc.component_selling_unit_id` +
  ` GROUP BY ppc.package_product_id)`;

/**
 * Cost of ONE selling unit of a PACKAGE line, rebuilt from its component
 * snapshots (`sale_item_package_components`), or NULL when the line has none.
 *
 * A package line's `cost_at_sale` is NULL whenever any component's cost was
 * unknown at sale time (a partial sum would freeze the margin too high). The
 * generic `p.cost * factor` fallback cannot rescue it: a package's own
 * `products.cost` is always NULL by design, so the line would cost 0 — a 100%
 * margin that nothing could ever correct. So, ahead of `p.cost`:
 *
 *  - each component snapshot's own `cost_at_sale` (a LINE total) wins;
 *  - a NULL snapshot uses its product's CURRENT cost × the base units drawn,
 *    so entering the missing cost later heals the line;
 *  - a component with neither contributes 0 (SUM skips NULL) rather than
 *    voiding the known components' cost.
 *  - EXCEPT the package's own (wrapped) part — the snapshot row naming the
 *    line's own product. Its "current cost" cannot be products.cost (NULL for a
 *    package by design), so a NULL own snapshot heals from the package's
 *    CURRENT recipe instead: Σ component cost × recipe quantity × unit factor,
 *    × the packages taken from wrapped stock. If any component that recipe
 *    needs has no cost, the whole term is NULL — summing only what is known
 *    would understate the cost and freeze the margin too high.
 *
 * Snapshot rows are line totals, signed (a return's rows are negative, like
 * its quantity), so dividing by the line quantity gives the per-selling-unit
 * figure every other branch of {@link unitCostExpr} returns.
 *
 * Only `sale_items` rows have snapshots. For any other table the lookup finds
 * nothing, yields NULL, and the chain falls through exactly as before.
 */
export const packageComponentUnitCostExpr = (item: string): string =>
  `((SELECT CASE WHEN MAX(pc.component_product_id = psi.product_id` +
  ` AND pc.cost_at_sale IS NULL AND prc.unit_cost IS NULL) = 1` +
  ` THEN NULL ELSE SUM(CASE WHEN pc.component_product_id = psi.product_id` +
  ` THEN COALESCE(pc.cost_at_sale, prc.unit_cost * pc.quantity_base)` +
  ` ELSE COALESCE(pc.cost_at_sale, cp.cost * pc.quantity_base) END) END` +
  ` FROM sale_item_package_components pc` +
  ` JOIN sale_items psi ON psi.id = pc.sale_item_id` +
  ` LEFT JOIN products cp ON cp.id = pc.component_product_id` +
  ` LEFT JOIN ${packageRecipeUnitCostTable} prc ON prc.package_product_id = pc.component_product_id` +
  ` WHERE pc.sale_item_id = ${item}.id) / NULLIF(${item}.quantity, 0))`;

/**
 * Cost of ONE selling unit of a line.
 *
 * @param item    alias of the line-item table (e.g. `si`, `pti`)
 * @param product alias of the joined `products` table (e.g. `p`)
 * @param opts.hasCostAtSale whether `item` has a `cost_at_sale` column.
 *        `sale_items` and `sales_invoice_items` do; `pos_transaction_items`
 *        and `sales_order_items` do not, and must use the scaled fallback.
 */
export const unitCostExpr = (
  item: string,
  product: string,
  opts: { hasCostAtSale: boolean }
): string => {
  const fallback = `${product}.cost * ${factorExpr(item)}`;
  if (!opts.hasCostAtSale) return `COALESCE(${fallback}, 0)`;
  // The snapshot WINS whenever one exists, including a deliberate 0. A filed
  // sale must keep meaning what it meant on the day it was filed, so editing a
  // product's cost today can never move yesterday's reported profit.
  //
  // `products.cost` is only a fallback for lines that have NO snapshot at all
  // (NULL), i.e. rows written before batch costing existed. Those are the only
  // rows that can still shift when a cost is edited, and there is nothing
  // better to cost them with — except a PACKAGE line, whose own p.cost is
  // always NULL: it is costed from its component snapshots first (see
  // packageComponentUnitCostExpr). A non-package line has no snapshot rows,
  // so that term is NULL for it and the chain is unchanged in effect.
  return `COALESCE(${item}.cost_at_sale, ${packageComponentUnitCostExpr(item)}, ${fallback}, 0)`;
};

/** Total cost of a line: quantity (in selling units) × cost per selling unit. */
export const lineCostExpr = (
  item: string,
  product: string,
  opts: { hasCostAtSale: boolean }
): string => `(${item}.quantity * ${unitCostExpr(item, product, opts)})`;

/** `SUM(...)` of {@link lineCostExpr}, for grouped report queries. */
export const sumLineCostExpr = (
  item: string,
  product: string,
  opts: { hasCostAtSale: boolean }
): string => `SUM(${lineCostExpr(item, product, opts)})`;
