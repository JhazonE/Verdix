/**
 * Product type predicate.
 *
 * Services are products that sell without stock: no FIFO batches, no stock
 * movements, no family sync, never out of stock.
 *
 * A package is a sellable bundle of other products. It is goods, not a service,
 * but holds no stock of its own: checkout deducts its components instead.
 *
 * Everything that branches on product type goes through this module so the
 * check lives in exactly one place.
 */

export type ProductType = 'standard' | 'service' | 'package';

export const PRODUCT_TYPES: readonly ProductType[] = ['standard', 'service', 'package'] as const;

/**
 * True only for an explicit 'service' type.
 *
 * Defaults to false for null/undefined/unknown values. This direction matters:
 * a missing type must behave as a stocked product, so a bad read can never
 * cause stock to silently stop being deducted.
 */
export function isService(product: { type?: string | null }): boolean {
  return product?.type === 'service';
}

/**
 * True only for an explicit 'package' type. Same safe default as isService:
 * a missing or unknown type is an ordinary stocked product.
 */
export function isPackage(product: { type?: string | null }): boolean {
  return product?.type === 'package';
}

/**
 * True when the product can be received or written off like ordinary goods:
 * anything that is neither a service nor a package. The purchase-order and
 * bad-order pickers use it — a package is assembled from components, never
 * received from a supplier or written off. Deliberately NOT
 * `type === 'standard'`: an absent or unknown type must still behave as an
 * ordinary stocked product.
 */
export function holdsOwnStock(product: { type?: string | null }): boolean {
  return !isService(product) && !isPackage(product);
}

/**
 * True when a manual stock adjustment (the bulk-adjustment picker) may target the
 * product: everything except a service. A package qualifies because it carries
 * real wrapped stock (assembled baskets) that can drift from reality like any
 * shelf stock. Like holdsOwnStock, an absent or unknown type is a stocked
 * product, never `=== 'standard'`.
 */
export function holdsAdjustableStock(product: { type?: string | null }): boolean {
  return !isService(product);
}
