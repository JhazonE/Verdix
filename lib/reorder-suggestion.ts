/**
 * Suggested purchase-order quantity for one line — the wand button on the
 * Add Purchase Order table.
 *
 *   suggested = units sold since the product's last PO delivery + reorder point
 *
 * i.e. replace what left the shelf since it was last restocked, then top up to
 * the reorder point. Both figures are in BASE units (products.stock and
 * reorder_point are kept in base units, and the sales query scales every line
 * by its selling_unit_factor), while a PO line is ordered in its own selling
 * unit — so the total is divided by the line's factor.
 *
 * The result is rounded UP to a whole number: a suggestion never carries
 * decimals ("10.000"), and rounding down would order short. The Qty input
 * itself still accepts a typed decimal.
 *
 * Net sales below zero (more returned than sold in the window) count as zero:
 * a return is not a reason to order less than the reorder point.
 *
 * Pure: no lib/mysql import, so the form can use it client-side.
 */
export function suggestOrderQuantity(input: {
  soldBase: number | string | null | undefined;
  reorderPointBase: number | string | null | undefined;
  factor: number | string | null | undefined;
}): number {
  const sold = Math.max(Number(input.soldBase) || 0, 0);
  const reorderPoint = Math.max(Number(input.reorderPointBase) || 0, 0);
  const factor = Number(input.factor) > 0 ? Number(input.factor) : 1;

  const units = (sold + reorderPoint) / factor;
  // Round to 6 places before ceil so float noise (0.30000000000000004) does
  // not push an exact whole number up by one.
  return Math.ceil(Math.round(units * 1e6) / 1e6);
}

/** What GET /api/products/[id]/reorder-suggestion returns in `data`. */
export type ReorderSuggestionData = {
  /** Net units sold (base units) since `since`, returns netted out. */
  soldBase: number;
  /** The product's current reorder point, base units (0 when unset). Read
   *  here rather than off the form line, which edit/reorder pre-fills without. */
  reorderPointBase: number;
  /** Start of the counted window, as 'YYYY-MM-DD HH:MM:SS' server-local time. */
  since: string;
  /** True when `since` is a PO delivery; false when no PO was ever received
   *  for this product and the window fell back to the last 30 days. */
  fromLastDelivery: boolean;
};

/** Days counted when a product has never been received on a PO. */
export const REORDER_FALLBACK_DAYS = 30;
