import type { Product } from '@/lib/types';
import { isPackage } from '@/lib/product-type';

/**
 * Inventory's availability line for a package, or null for any other product:
 * "Available: 4 (2 wrapped + 2 from components)", or just
 * "Available: 3 (from components)" when nothing is wrapped. `product.stock` on
 * a package is already wrapped + derived (applyPackageData); the parts come
 * from packageWrappedStock / packageDerivedStock. A negative wrapped figure
 * reads as 0, as it counts for selling.
 */
export function packageAvailabilityText(product: Pick<Product, 'type' | 'stock' | 'packageWrappedStock' | 'packageDerivedStock'>): string | null {
  if (!isPackage(product)) return null;
  const total = Number(product.stock) || 0;
  const wrapped = Math.max(Number(product.packageWrappedStock) || 0, 0);
  const derived = Math.max(Number(product.packageDerivedStock) || 0, 0);
  return wrapped > 0
    ? `Available: ${total} (${wrapped} wrapped + ${derived} from components)`
    : `Available: ${total} (from components)`;
}

/**
 * The product as the per-product Adjust Stock / Physical Count dialogs must see
 * it. Those dialogs compute variance and projection from `product.stock`, but
 * an adjustment or count on a package acts on its WRAPPED stock only — the
 * stored products.stock. Left as is, a count of 2 wrapped baskets against a
 * displayed 5 (2 wrapped + 3 from components) would file a variance of -3.
 * The bulk-adjustment picker makes the same substitution.
 */
export function adjustableStockView(product: Product): Product {
  return isPackage(product)
    ? { ...product, stock: Number(product.packageWrappedStock) || 0 }
    : product;
}
