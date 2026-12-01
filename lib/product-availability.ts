/**
 * Whether a product has been marked Unavailable (Add/Edit Product → Inventory
 * tab → Availability) and so must not be sold at the POS.
 *
 * Only an explicit "Unavailable" blocks. NULL, blank and "Available" all sell,
 * and so does any other stray value: this gate stops a sale at the till, so
 * an unrecognised legacy value must fail open rather than lock a cashier out
 * of a product nobody deliberately switched off.
 *
 * Shared by the POS cart (use-pos.ts handleAddItem) and the checkout route so
 * the two can never disagree about what "unavailable" means. Pure — safe to
 * import from client code.
 */
export function isProductUnavailable(availability: unknown): boolean {
  return typeof availability === 'string' && availability.trim().toLowerCase() === 'unavailable';
}

export const PRODUCT_UNAVAILABLE_TITLE = 'Item Unavailable';

export function productUnavailableMessage(name: string): string {
  return `${name} is marked unavailable and cannot be sold.`;
}
