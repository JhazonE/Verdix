import mysql from 'mysql2/promise';
import { getBaseUnitsForProducts, type SellingUnit } from '../selling-units';
import { isProductUnavailable, productUnavailableMessage } from '../product-availability';
import {
  packageBlockingComponent, packageSaleBlockedBy, packageWholeQuantityMessage, splitPackageSale,
  type PackageComponent,
} from '../package-components';
import { loadPackageComponents } from '../package-components-db';
import { isPackage } from '../product-type';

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
 * `items[].type` is a HINT, read before the lock, used only to decide which
 * recipes to load (and so which component rows to lock). The checkout route
 * passes the type from its own pre-transaction products.type read — the one
 * validateSingleDocumentType uses — so finding packages costs no extra query,
 * and a cart with no package hint makes exactly the queries it made before
 * packages existed. The hint is verified against the LOCKED rows: a package
 * that was not hinted (its type changed in between) is refused, never sold
 * with its components unlocked.
 *
 * Extracted from app/api/pos/checkout/route.ts so the lock set can be tested
 * directly (tests/unit/process-sale-leg-package.test.ts).
 */
export async function lockCartProducts(
  connection: mysql.PoolConnection,
  items: { id: string; type?: string | null; quantity?: number | string | null }[],
): Promise<LockedCart> {
  const products = new Map<string, any>();
  const baseUnits = new Map<string, SellingUnit>();
  const packageComponents = new Map<string, PackageComponent[]>();
  const uniqueItemIds: string[] = [...new Set(items.map((it) => String(it.id)))];
  if (uniqueItemIds.length === 0) {
    return { products, baseUnits, packageComponents, lockedIds: [] };
  }

  // Package recipes, loaded ONCE and BEFORE the lock: a package's components
  // are deducted by processSaleLeg, so their rows must be in the same
  // id-ordered lock set as the cart's own, or two terminals selling a package
  // and one of its components in opposite order could deadlock. This one map
  // then feeds both the guards below and processSaleLeg, so the components
  // deducted are exactly the ones locked.
  const hintedPackageIds = [
    ...new Set(items.filter((it) => isPackage(it)).map((it) => String(it.id))),
  ];
  if (hintedPackageIds.length > 0) {
    const loaded = await loadPackageComponents(hintedPackageIds, connection);
    // loadPackageComponents leaves a package with no recipe rows out of the
    // map. Record it as an empty recipe so the guard below can tell "hinted,
    // but has no contents" from "never hinted".
    for (const pid of hintedPackageIds) packageComponents.set(pid, loaded.get(pid) ?? []);
  }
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

  // Package guards, against the LOCKED rows' type (not the hint). Same place,
  // same rollback, same 409 as the check above:
  //  - a package with no loaded recipe was not hinted, so its components are
  //    not in the lock set: refuse rather than deduct them unlocked;
  //  - a package is sold in whole packages only: a return restores whole
  //    packages, so 1.5 of a bundle could never be returned cleanly;
  //  - wrapped (pre-assembled) stock sells first, so the recipe checks below
  //    apply only when the cart needs MORE than the wrapped stock, i.e. some
  //    packages are assembled at the counter. The wrapped figure is the locked
  //    row's own stock, never the client's. Every line of the same package is
  //    judged on their combined quantity, since they share that stock;
  //  - an empty recipe then would sell while deducting nothing;
  //  - a component marked Unavailable (or an orphaned recipe row, which
  //    loadPackageComponents reports as Unavailable) blocks that counter part.
  // A line with no quantity cannot be split, so it is judged as needing the
  // components (fail closed, the checks as they were before wrapped stock).
  for (const row of productRowsForItems || []) {
    if (!isPackage(row)) continue;
    const components = packageComponents.get(String(row.id));
    if (components === undefined) {
      throw unavailableError(
        `${row.name} changed since it was added to the cart. Remove it and scan it again.`,
      );
    }
    let cartQty = 0;
    let qtyUnknown = false;
    for (const it of items) {
      if (String(it.id) !== String(row.id)) continue;
      if (it.quantity == null) {
        qtyUnknown = true;
        continue;
      }
      if (!Number.isInteger(Number(it.quantity))) {
        throw unavailableError(packageWholeQuantityMessage(row.name));
      }
      cartQty += Number(it.quantity);
    }
    const wrapped = Number(row.stock) || 0;
    const needsComponents = qtyUnknown || splitPackageSale(cartQty, wrapped).fromComponents > 0;
    if (needsComponents && components.length === 0) {
      throw unavailableError(`${row.name} has no contents set up and cannot be sold.`);
    }
    const blockedBy = packageBlockingComponent(components);
    const blocking = qtyUnknown
      ? blockedBy
      : packageSaleBlockedBy({ packageWrappedStock: wrapped, packageBlockedBy: blockedBy }, cartQty);
    if (blocking) throw unavailableError(productUnavailableMessage(blocking));
  }

  const fetchedUnits = await getBaseUnitsForProducts(uniqueItemIds, connection);
  for (const [pid, unit] of fetchedUnits) baseUnits.set(pid, unit);

  return { products, baseUnits, packageComponents, lockedIds };
}

function unavailableError(message: string): Error {
  const err: any = new Error(message);
  err.productUnavailable = true;
  return err;
}
