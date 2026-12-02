/**
 * How the stock-valuation reports (Inventory, Stock on Hand & Valuation) put a
 * cost on the stock on hand. Pure SQL fragments — no DB import, client-safe.
 *
 * Ordinary products: `stock × cost`, unchanged (see the history in
 * app/api/reports/cost-vs-retail/route.ts for why not batches).
 *
 * Packages: a package's `products.cost` is NULL by design, so `stock × cost`
 * valued every wrapped basket at ₱0 — assembling baskets made their value
 * vanish from the report. A package's real cost lives on the batches its
 * wrapped stock was built into, so it is valued at Σ quantity_remaining ×
 * unit_cost over its batches that still hold stock. A package with no such
 * batches falls back to the ordinary expression.
 */

/** Cost value of the stock on hand of the product aliased `p`. */
export const stockCostValueExpr = (p = 'p'): string =>
  `(CASE WHEN ${p}.type = 'package' THEN COALESCE(` +
  `(SELECT SUM(ivb.quantity_remaining * ivb.unit_cost) FROM inventory_batches ivb` +
  ` WHERE ivb.product_id = ${p}.id AND ivb.quantity_remaining > 0),` +
  ` ${p}.stock * COALESCE(${p}.cost, 0))` +
  ` ELSE ${p}.stock * COALESCE(${p}.cost, 0) END)`;

/**
 * Which products a valuation report lists: every standard product (services
 * hold no stock), plus packages that hold wrapped stock. A package with none
 * is left out so it does not pad the report with zero rows or read as
 * out-of-stock (stock-status lists keep excluding packages).
 */
export const valuedProductCondition = (p = 'p'): string =>
  `(${p}.type = 'standard' OR (${p}.type = 'package' AND ${p}.stock > 0))`;
