/**
 * Package products (bundles): database access. Server-only — imports lib/mysql.
 * The pure helpers and types live in lib/package-components.ts (client-safe).
 */
import { query } from './mysql';
import type { PackageComponent } from './package-components';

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
