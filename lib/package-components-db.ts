/**
 * Package products (bundles): database access. Server-only — imports lib/mysql.
 * The pure helpers and types live in lib/package-components.ts (client-safe).
 */
import { v4 as uuidv4 } from 'uuid';
import { query } from './mysql';
import type { PackageComponent } from './package-components';
import { updateStockAndRecordMovement } from './stock-movements';

/** A recipe row as the product form submits it. */
export interface SubmittedPackageComponent {
  componentProductId: string;
  sellingUnitId: string;
  quantity: number;
}

/**
 * A recipe problem worth showing the user verbatim (an unknown product, a unit
 * that is not that product's). Callers turn it into `{ success: false, message }`.
 */
export class PackageRecipeError extends Error {}

/** Runs one statement on `conn` when given, else on the pool; always returns rows. */
async function run(sql: string, params: any[], conn?: any): Promise<any[]> {
  if (conn) {
    const [rows] = await conn.query(sql, params);
    return rows;
  }
  return query(sql, params);
}

const MISSING_COMPONENT = '(missing component)';
const MISSING_UNIT = '(missing unit)';

/**
 * Recipes for the given packages, keyed by package id. ONE query.
 *
 * The component_* columns have no foreign key (see migration 160), so a recipe
 * row can point at a product or selling unit that has since been deleted. Those
 * rows are LEFT JOINed and returned as Unavailable, zero-stock components so the
 * package is blocked rather than silently sold short. A package with no recipe
 * rows is absent from the map.
 */
export async function loadPackageComponents(
  packageIds: string[],
  conn?: any,
): Promise<Map<string, PackageComponent[]>> {
  const result = new Map<string, PackageComponent[]>();
  const ids = Array.from(new Set(packageIds));
  if (ids.length === 0) return result;

  const rows = await run(
    `SELECT ppc.package_product_id    AS packageId,
            ppc.component_product_id  AS componentProductId,
            ppc.component_selling_unit_id AS sellingUnitId,
            ppc.quantity              AS quantity,
            p.id                      AS productRowId,
            p.name                    AS productName,
            p.stock                   AS stock,
            p.availability            AS availability,
            p.cost                    AS cost,
            p.warehouse_id            AS warehouseId,
            p.type                    AS type,
            su.id                     AS unitRowId,
            su.name                   AS unitName,
            su.factor                 AS factor
       FROM product_package_components ppc
       LEFT JOIN products p ON p.id = ppc.component_product_id
       LEFT JOIN product_selling_units su ON su.id = ppc.component_selling_unit_id
      WHERE ppc.package_product_id IN (?)
      ORDER BY ppc.package_product_id, ppc.sort_order, ppc.id`,
    [ids],
    conn,
  );

  for (const r of rows) {
    const productGone = r.productRowId === null || r.productRowId === undefined;
    const unitGone = r.unitRowId === null || r.unitRowId === undefined;
    const orphan = productGone || unitGone;

    const component: PackageComponent = {
      componentProductId: r.componentProductId,
      componentName: productGone ? MISSING_COMPONENT : r.productName,
      sellingUnitId: r.sellingUnitId,
      sellingUnitName: unitGone ? MISSING_UNIT : r.unitName,
      factor: unitGone ? 1 : Number(r.factor),
      quantity: Number(r.quantity),
      stock: orphan ? 0 : Number(r.stock ?? 0),
      availability: orphan ? 'Unavailable' : (r.availability ?? null),
      cost: orphan || r.cost === null || r.cost === undefined ? null : Number(r.cost),
      warehouseId: productGone ? null : (r.warehouseId ?? null),
      type: productGone ? null : (r.type ?? null),
    };

    const list = result.get(r.packageId);
    if (list) list.push(component);
    else result.set(r.packageId, [component]);
  }
  return result;
}

/**
 * Builds PackageComponent rows from what the product form SUBMITTED, in the
 * order it was submitted, so validatePackageRecipe checks the recipe about to
 * be saved rather than whatever is stored. ONE query.
 *
 * Each selling unit is joined on its id AND on belonging to the submitted
 * product: a unit id from another product (stale form, bypassed UI) must not
 * pass as this component's unit, because checkout would then deduct with the
 * wrong factor. That, a product id that does not exist, and a row with no ids
 * all throw PackageRecipeError naming the row — never silently dropped, since
 * dropping a row would save a smaller package than the user asked for.
 *
 * Type, warehouse, duplicate-unit and quantity rules are NOT checked here;
 * the real `type`/`warehouseId` are returned so validatePackageRecipe can.
 */
export async function loadComponentCandidates(
  items: SubmittedPackageComponent[],
  conn?: any,
): Promise<PackageComponent[]> {
  if (!items || items.length === 0) return [];

  for (const item of items) {
    if (!String(item?.componentProductId ?? '').trim() || !String(item?.sellingUnitId ?? '').trim()) {
      throw new PackageRecipeError('Every package row needs a product and a unit.');
    }
  }

  const productIds = Array.from(new Set(items.map((i) => String(i.componentProductId))));
  const unitIds = Array.from(new Set(items.map((i) => String(i.sellingUnitId))));

  const rows = await run(
    `SELECT p.id           AS productId,
            p.name         AS productName,
            p.stock        AS stock,
            p.availability AS availability,
            p.cost         AS cost,
            p.warehouse_id AS warehouseId,
            p.type         AS type,
            su.id          AS unitId,
            su.name        AS unitName,
            su.factor      AS factor
       FROM products p
       LEFT JOIN product_selling_units su
              ON su.product_id = p.id AND su.id IN (?)
      WHERE p.id IN (?)`,
    [unitIds, productIds],
    conn,
  );

  const products = new Map<string, any>();
  const units = new Map<string, any>(); // key: `${productId}\u0000${unitId}`
  for (const r of rows) {
    products.set(String(r.productId), r);
    if (r.unitId !== null && r.unitId !== undefined) {
      units.set(`${r.productId}\u0000${r.unitId}`, r);
    }
  }

  return items.map((item) => {
    const productId = String(item.componentProductId);
    const product = products.get(productId);
    if (!product) {
      throw new PackageRecipeError(
        `Package component "${productId}" no longer exists. Remove that row and add the product again.`,
      );
    }
    const unit = units.get(`${productId}\u0000${String(item.sellingUnitId)}`);
    if (!unit) {
      throw new PackageRecipeError(
        `${product.productName}: the selected unit is not one of its selling units (it may have been removed). Pick its unit again.`,
      );
    }
    return {
      componentProductId: productId,
      componentName: product.productName,
      sellingUnitId: String(unit.unitId),
      sellingUnitName: unit.unitName,
      factor: Number(unit.factor),
      quantity: Number(item.quantity),
      stock: Number(product.stock ?? 0),
      availability: product.availability ?? null,
      cost: product.cost === null || product.cost === undefined ? null : Number(product.cost),
      warehouseId: product.warehouseId ?? null,
      type: product.type ?? null,
    };
  });
}

/**
 * Replaces a package's recipe wholesale with `items`, in their given order
 * (sort_order = position). Runs on the caller's connection so it commits or
 * rolls back with the product save. An empty list clears the recipe.
 */
export async function replacePackageComponents(
  conn: any,
  packageId: string,
  items: SubmittedPackageComponent[],
): Promise<void> {
  await conn.query('DELETE FROM product_package_components WHERE package_product_id = ?', [packageId]);
  if (!items || items.length === 0) return;
  const values = items.map((item, i) => [
    `ppc_${uuidv4()}`,
    packageId,
    String(item.componentProductId),
    String(item.sellingUnitId),
    Number(item.quantity),
    i,
  ]);
  await conn.query(
    `INSERT INTO product_package_components
       (id, package_product_id, component_product_id, component_selling_unit_id, quantity, sort_order)
     VALUES ?`,
    [values],
  );
}

/** Names of the packages whose recipe uses `productId`, sorted; empty when none. */
export async function packagesContaining(productId: string, conn?: any): Promise<string[]> {
  const rows = await run(
    `SELECT DISTINCT p.name AS name
       FROM product_package_components ppc
       JOIN products p ON p.id = ppc.package_product_id
      WHERE ppc.component_product_id = ?
      ORDER BY p.name`,
    [productId],
    conn,
  );
  return rows.map((r: any) => String(r.name));
}

/** True when any sale line references the product. */
export async function productHasSales(productId: string, conn?: any): Promise<boolean> {
  const rows = await run('SELECT 1 FROM sale_items WHERE product_id = ? LIMIT 1', [productId], conn);
  return rows.length > 0;
}

/** Throws Error(message) when any of the given product ids is a package. */
export async function assertNoPackages(
  productIds: string[],
  message: string,
  conn?: any,
): Promise<void> {
  const ids = Array.from(new Set(productIds));
  if (ids.length === 0) return;
  const rows = await run(
    `SELECT id FROM products WHERE id IN (?) AND type = 'package' LIMIT 1`,
    [ids],
    conn,
  );
  if (rows.length > 0) throw new Error(message);
}

/**
 * Puts back the component stock a package sale line took, read from its
 * sale_item_package_components snapshot — NEVER from the current recipe, so a
 * recipe edited since the sale cannot change what a void or return gives back.
 *
 * Returns false (and writes nothing) when the line has no snapshot rows: it is
 * not a package line, and the caller restores the line's own product as before.
 * That presence check is the ONLY package test — the product's current type is
 * deliberately not consulted, so a pre-feature sale behaves exactly as it did.
 *
 * Each snapshot row restores `quantity_base × ratio` base units through
 * updateStockAndRecordMovement (ratio = returnedQty / soldQty; 1 for a void).
 * A component product deleted since the sale is skipped with a warning, the
 * same way processReturnLeg skips a deleted product: its stock cannot be put
 * back, and that must not block the void or return.
 *
 * With `writeNegativeRowsFor` (a return's sale_items id), it also files one
 * negative snapshot row per original row under that id, so component-level
 * reports net the return out: quantity_base and cost_at_sale scaled by -ratio
 * (NULL cost stays NULL — unknown, never 0), batch_source NULL.
 */
export async function restorePackageComponents(
  conn: any,
  params: {
    originalSaleItemId: string;
    ratio: number;
    movementType: 'adjustment' | 'return';
    referenceId: string;
    note: string;
    writeNegativeRowsFor?: string;
  },
): Promise<boolean> {
  const { originalSaleItemId, ratio, movementType, referenceId, note, writeNegativeRowsFor } = params;

  // Snapshot ids are `${itemId}-C${n}`: order by length first so C10 follows C9.
  const [rows]: any = await conn.query(
    `SELECT component_product_id, component_product_name, selling_unit_id, selling_unit_name,
            selling_unit_factor, quantity_base, cost_at_sale
       FROM sale_item_package_components
      WHERE sale_item_id = ?
      ORDER BY CHAR_LENGTH(id), id`,
    [originalSaleItemId],
  );
  if (!rows || rows.length === 0) return false;

  if (!Number.isFinite(ratio) || ratio <= 0) {
    throw new Error(`Invalid restore ratio for package line ${originalSaleItemId}: ${ratio}`);
  }

  const componentIds = Array.from(new Set(rows.map((r: any) => String(r.component_product_id))));
  const [existing]: any = await conn.query('SELECT id FROM products WHERE id IN (?)', [componentIds]);
  const alive = new Set((existing || []).map((r: any) => String(r.id)));

  // Restore in product-id order, the order checkout locks in, so a void and a
  // concurrent checkout cannot take the same component locks in opposite order.
  const byProduct = [...rows].sort((a: any, b: any) =>
    String(a.component_product_id).localeCompare(String(b.component_product_id)),
  );
  for (const r of byProduct) {
    const productId = String(r.component_product_id);
    if (!alive.has(productId)) {
      console.warn(
        `[Packages] Component ${productId} (${r.component_product_name}) of package line ` +
          `${originalSaleItemId} no longer exists; its stock was not restored.`,
      );
      continue;
    }
    await updateStockAndRecordMovement(
      productId,
      Number(r.quantity_base) * ratio,
      movementType,
      referenceId,
      movementType,
      note,
      conn,
    );
  }

  if (writeNegativeRowsFor) {
    // ONE multi-row insert: a return on a remote DB pays per round trip.
    const values = rows.map((r: any, i: number) => [
      `${writeNegativeRowsFor}-C${i + 1}`,
      writeNegativeRowsFor,
      r.component_product_id,
      r.component_product_name,
      r.selling_unit_id,
      r.selling_unit_name,
      r.selling_unit_factor,
      -(Number(r.quantity_base) * ratio),
      r.cost_at_sale === null || r.cost_at_sale === undefined
        ? null
        : -(Number(r.cost_at_sale) * ratio),
      null,
    ]);
    await conn.query(
      `INSERT INTO sale_item_package_components (
         id, sale_item_id, component_product_id, component_product_name,
         selling_unit_id, selling_unit_name, selling_unit_factor,
         quantity_base, cost_at_sale, batch_source
       ) VALUES ?`,
      [values],
    );
  }

  return true;
}
