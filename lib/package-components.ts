/**
 * Package products (bundles): pure helpers.
 *
 * A package holds no stock of its own; what can be sold is bounded by its
 * components. Everything here is pure and client-safe — it must NOT import
 * lib/mysql (directly or transitively), because the client Package Contents tab
 * imports it and a server-only import breaks `next build` without tripping
 * typecheck or the unit tests. Anything that reads the database lives in
 * lib/package-components-db.ts.
 */
import { isProductUnavailable } from './product-availability';

export interface PackageComponent {
  componentProductId: string;
  componentName: string;
  sellingUnitId: string;
  sellingUnitName: string;
  factor: number;
  /** In the selling unit's terms (2 cases, not 24 pieces). */
  quantity: number;
  /** The component product's products.stock, in base units. */
  stock: number;
  availability: string | null;
  /** The component product's products.cost, per BASE unit. */
  cost: number | null;
  warehouseId: string | null;
  type: string | null;
}

export const PACKAGE_SALES_REFUSAL = 'Package products can only be sold from the POS.';
export const PACKAGE_STOCK_REFUSAL = 'Package products have no stock of their own.';
/** Wrapped stock counts whole packages; an adjustment or count may not leave a fraction. */
export const PACKAGE_WHOLE_STOCK_MESSAGE = 'Package stock must be a whole number.';

/** Checkout's refusal for a fractional package line (returns need whole packages). */
export function packageWholeQuantityMessage(packageName: string): string {
  return `${packageName} can only be sold in whole packages.`;
}

/**
 * True when `e` is an error assertNoPackages or assertWholePackageQuantities
 * throws. Routes use it to answer a refusal with HTTP 400 while a genuine
 * failure (a dropped DB connection) still falls through to their usual 500 —
 * both are plain Errors, so the message is the only thing that tells them apart.
 */
export function isPackageRefusal(e: unknown): boolean {
  return (
    e instanceof Error &&
    (e.message === PACKAGE_SALES_REFUSAL ||
      e.message === PACKAGE_STOCK_REFUSAL ||
      e.message === PACKAGE_WHOLE_STOCK_MESSAGE)
  );
}

/** Base units one component draws for `packageQty` packages. */
export function componentQtyBase(
  c: Pick<PackageComponent, 'quantity' | 'factor'>,
  packageQty: number,
): number {
  return packageQty * c.quantity * c.factor;
}

/**
 * How many whole packages the components can currently supply: the minimum over
 * components of floor(stock / base units per package). An empty recipe is 0, and
 * so is a row that draws nothing or less (quantity 0) — an unusable recipe must
 * fail closed rather than divide by zero into "infinite stock". Never negative.
 */
export function packageAvailableQty(components: PackageComponent[]): number {
  if (components.length === 0) return 0;
  let min = Infinity;
  for (const c of components) {
    const perPackage = componentQtyBase(c, 1);
    if (!(perPackage > 0)) return 0;
    const n = Math.floor(Number(c.stock) / perPackage);
    if (n < min) min = n;
  }
  return Number.isFinite(min) ? Math.max(0, min) : 0;
}

/**
 * How a sale of `qty` packages divides between assembled (wrapped) stock and
 * the components. Wrapped stock sells first; only the remainder is drawn from
 * the components. A zero or negative wrapped figure simply contributes nothing:
 * the whole `qty` comes from components. Wrapped stock counts whole packages,
 * so a stray fraction (2.5) is floored (2) rather than sold as half a basket.
 */
export function splitPackageSale(
  qty: number,
  wrappedStock: number,
): { fromStock: number; fromComponents: number } {
  const fromStock = Math.min(qty, Math.floor(Math.max(Number(wrappedStock) || 0, 0)));
  return { fromStock, fromComponents: qty - fromStock };
}

/**
 * Whole packages that can be sold right now: the assembled (wrapped) stock plus
 * what the components could still supply. A negative wrapped figure is floored
 * at 0 so it never reduces what the components can supply.
 */
export function packageSellableQty(wrappedStock: number, components: PackageComponent[]): number {
  return Math.max(Number(wrappedStock) || 0, 0) + packageAvailableQty(components);
}

/**
 * The component blocking a sale of `qty` packages, or null. A blocking
 * (Unavailable) component only matters for the part drawn from components, so a
 * sale fully covered by wrapped stock is never blocked by one.
 */
export function packageSaleBlockedBy(
  product: { packageWrappedStock: number; packageBlockedBy: string | null },
  qty: number,
): string | null {
  return splitPackageSale(qty, product.packageWrappedStock).fromComponents > 0
    ? product.packageBlockedBy
    : null;
}

/** Name of the first component marked Unavailable, or null when none is. */
export function packageBlockingComponent(components: PackageComponent[]): string | null {
  const hit = components.find((c) => isProductUnavailable(c.availability));
  return hit ? hit.componentName : null;
}

/**
 * Σ cost × quantity × factor, i.e. what one package costs to assemble. Null
 * when any component's cost is unknown (a partial sum would understate it) and
 * when there are no components at all (no recipe means no known cost, not a
 * free one).
 */
export function packageComponentCostSum(components: PackageComponent[]): number | null {
  if (components.length === 0) return null;
  let sum = 0;
  for (const c of components) {
    if (c.cost === null || c.cost === undefined) return null;
    sum += Number(c.cost) * c.quantity * c.factor;
  }
  return sum;
}

/** First problem with a recipe as a user-facing message, or null when it is sound. */
export function validatePackageRecipe(
  pkg: { id?: string; warehouseId: string | null },
  components: PackageComponent[],
): string | null {
  if (components.length === 0) return 'A package needs at least one component.';

  const seenUnits = new Set<string>();
  for (const c of components) {
    if (pkg.id && c.componentProductId === pkg.id) {
      return 'A package cannot contain itself.';
    }
    if (c.type === 'package') {
      return `${c.componentName} is a package. A package cannot contain another package.`;
    }
    if (c.type === 'service') {
      return `${c.componentName} is a service and has no stock to deduct.`;
    }
    if ((c.warehouseId ?? null) !== (pkg.warehouseId ?? null)) {
      return `${c.componentName} must be in the same warehouse as the package.`;
    }
    if (seenUnits.has(c.sellingUnitId)) {
      return `${c.componentName} (${c.sellingUnitName}) is listed twice.`;
    }
    seenUnits.add(c.sellingUnitId);
    const qty = Number(c.quantity);
    if (!(Number.isFinite(qty) && qty > 0)) {
      return `${c.componentName}: quantity must be greater than 0.`;
    }
  }
  return null;
}

/** The part of a component that is safe and useful to send to a browser. */
export interface PackageComponentView {
  componentProductId: string;
  componentName: string;
  sellingUnitId: string;
  sellingUnitName: string;
  factor: number;
  quantity: number;
}

/**
 * Stamps a package product with what its components say: the recipe,
 * `packageWrappedStock` (the stored products.stock: packages already assembled),
 * `packageDerivedStock` (whole packages the components can supply), `stock`
 * (the sum of the two, floored so a negative wrapped figure never subtracts),
 * `packageBlockedBy` (the first Unavailable component's name, or null) and
 * `packageCost`.
 *
 * `availability` is deliberately left alone. It is the package's OWN field, and
 * the Edit Product form saves back whatever it loaded — overwriting it with a
 * derived value would turn a transient component shortage into a permanent
 * "Unavailable" on the package. An empty recipe contributes 0 derived stock and no
 * blocking name: there is no component to blame, and inventing one would lie.
 *
 * Mutates `product` in place; both product read paths call it on freshly built
 * row objects. Pure — no database access (see loadPackageComponents).
 */
export function applyPackageData(product: any, components: PackageComponent[]): void {
  product.packageComponents = components.map(
    (c): PackageComponentView => ({
      componentProductId: c.componentProductId,
      componentName: c.componentName,
      sellingUnitId: c.sellingUnitId,
      sellingUnitName: c.sellingUnitName,
      factor: c.factor,
      quantity: c.quantity,
    }),
  );
  const wrapped = Number(product.stock) || 0;
  product.packageWrappedStock = wrapped;
  product.packageDerivedStock = packageAvailableQty(components);
  product.stock = packageSellableQty(wrapped, components);
  product.packageBlockedBy = packageBlockingComponent(components);
  product.packageCost = packageComponentCostSum(components);
}

/**
 * One row per component a POS sale/return line consumed, for the stock-planning
 * reports that answer "how fast is this leaving the shelf" (velocity,
 * stock & sales, out of stock, sales history).
 *
 *  - `base_qty` is signed: a return writes negative snapshot rows under its own
 *    negative sale_items row, so a plain SUM nets returns out.
 *  - `sold_at` is the sale's date; `line_at` is the sale_items row's own
 *    created_at, which for a return is when it was returned.
 *  - The package's OWN (wrapped) part — a snapshot row naming the line's own
 *    product — is skipped: selling a pre-assembled basket consumed no
 *    component, and the package's own sale is already its sale_items line.
 *
 * `where` must be the SAME condition list the caller applies to its ordinary
 * `sale_items` rows (aliases `si` and `st`: posSaleSql('st') plus its date
 * filters). Reusing it, rather than inventing a second filter, is what makes a
 * component count, net and void exactly as the package's own line does.
 *
 * Pure string builder: no lib/mysql import, so it stays client-safe.
 */
export function packageComponentLinesSql(where: string): string {
  return `SELECT pc.component_product_id AS product_id,
                 pc.quantity_base AS base_qty,
                 st.created_at AS sold_at,
                 si.created_at AS line_at
            FROM sale_item_package_components pc
            JOIN sale_items si ON si.id = pc.sale_item_id
            JOIN sales_transactions st ON si.sale_id = st.id
           WHERE (${where})
             AND pc.component_product_id <> si.product_id`;
}
