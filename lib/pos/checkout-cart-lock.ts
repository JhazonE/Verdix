import mysql from 'mysql2/promise';
import { getBaseUnitsForProducts, type SellingUnit } from '../selling-units';
import { isProductUnavailable, productUnavailableMessage } from '../product-availability';
import { packageBlockingComponent, type PackageComponent } from '../package-components';
import { loadPackageComponents } from '../package-components-db';

export interface LockedCart {
  /** Product rows for the cart's own ids (processSaleLeg's columns + loyalty's). */
  products: Map<string, any>;
  baseUnits: Map<string, SellingUnit>;
  /** Recipes of the cart's package lines; pass to processSaleLeg as prefetched. */
  packageComponents: Map<string, PackageComponent[]>;
  /** Every id the up-front FOR UPDATE locked, deduped and id-sorted. */
  lockedIds: string[];
}

/**
 * Takes every product row lock a checkout needs UP FRONT (the cart's products
 * AND the components of any package in it), prefetches the rows the item loop
 * reads, and refuses an unavailable product or package before any stock moves.
 * Throws an Error with `productUnavailable = true` for the latter; the caller's
 * transaction rollback undoes the whole sale, SI number included.
 *
 * Extracted from app/api/pos/checkout/route.ts so the lock set can be tested
 * directly (tests/unit/process-sale-leg-package.test.ts).
 */
export async function lockCartProducts(
  connection: mysql.PoolConnection,
  itemIds: string[],
): Promise<LockedCart> {
  const products = new Map<string, any>();
  const baseUnits = new Map<string, SellingUnit>();
  const uniqueItemIds: string[] = [...new Set(itemIds.map(String))];
  if (uniqueItemIds.length === 0) {
    return { products, baseUnits, packageComponents: new Map(), lockedIds: [] };
  }

  // Package recipes, loaded ONCE and BEFORE the lock: a package's components
  // are deducted by processSaleLeg, so their rows must be in the same
  // id-ordered lock set as the cart's own, or two terminals selling a package
  // and one of its components in opposite order could deadlock. The type read
  // that finds the packages is deliberately non-locking (it only decides what
  // to lock). This one map then feeds both the availability guard below and
  // processSaleLeg, so the components deducted are exactly the ones locked.
  const [typeRows]: any = await connection.query(
    `SELECT id FROM products WHERE id IN (?) AND type = 'package'`,
    [uniqueItemIds],
  );
  const packageIds = (typeRows || []).map((r: any) => String(r.id));
  const packageComponents = await loadPackageComponents(packageIds, connection);
  const componentIds: string[] = [];
  for (const list of packageComponents.values()) {
    for (const c of list) componentIds.push(String(c.componentProductId));
  }

  // Take every product row lock this sale needs UP FRONT, in one statement
  // ordered by id, before any stock is touched. See the note at the call site
  // in app/api/pos/checkout/route.ts.
  const lockedIds = [...new Set([...uniqueItemIds, ...componentIds])].sort();
  const lockPlaceholders = lockedIds.map(() => '?').join(',');
  await connection.query(
    `SELECT id FROM products WHERE id IN (${lockPlaceholders}) ORDER BY id FOR UPDATE`,
    lockedIds,
  );

  const placeholders = uniqueItemIds.map(() => '?').join(',');
  const [productRowsForItems]: any = await connection.query(
    `SELECT
       p.id, p.parent_id, p.unit_of_measure, p.name, p.stock, p.type, p.cost,
       c.markup_percentage, p.category, p.earns_points, p.availability
     FROM products p
     LEFT JOIN categories c ON p.category = c.name
     WHERE p.id IN (${placeholders})`,
    uniqueItemIds,
  );
  for (const row of productRowsForItems || []) products.set(String(row.id), row);

  const unavailableNames = (productRowsForItems || [])
    .filter((row: any) => isProductUnavailable(row.availability))
    .map((row: any) => row.name);
  if (unavailableNames.length > 0) {
    const err: any = new Error(
      unavailableNames.length === 1
        ? productUnavailableMessage(unavailableNames[0])
        : `These items are marked unavailable and cannot be sold: ${unavailableNames.join(', ')}. Void them and try again.`,
    );
    err.productUnavailable = true;
    throw err;
  }

  // A package is also blocked when any of its components is marked
  // Unavailable (or its recipe row is orphaned, which loadPackageComponents
  // reports as Unavailable). Same place, same rollback, same 409.
  for (const pid of packageIds) {
    const blocking = packageBlockingComponent(packageComponents.get(pid) ?? []);
    if (blocking) {
      const err: any = new Error(productUnavailableMessage(blocking));
      err.productUnavailable = true;
      throw err;
    }
  }

  const fetchedUnits = await getBaseUnitsForProducts(uniqueItemIds, connection);
  for (const [pid, unit] of fetchedUnits) baseUnits.set(pid, unit);

  return { products, baseUnits, packageComponents, lockedIds };
}
