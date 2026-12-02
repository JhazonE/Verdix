/**
 * Package products (bundles): database access. Server-only — imports lib/mysql.
 * The pure helpers and types live in lib/package-components.ts (client-safe).
 */
import { v4 as uuidv4 } from 'uuid';
import { query } from './mysql';
import { PACKAGE_WHOLE_STOCK_MESSAGE, type PackageComponent } from './package-components';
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
 * Throws Error(PACKAGE_WHOLE_STOCK_MESSAGE) when a PACKAGE is given a fractional
 * quantity. Wrapped stock counts whole packages, so an adjustment or a counted
 * figure with a fraction on one is refused; ordinary products (stock is
 * DECIMAL) keep accepting fractions.
 *
 * Entries with a whole (or non-finite — other checks own that) quantity can
 * never trip it, so the products lookup is skipped entirely unless at least
 * one entry is fractional: an ordinary integer adjustment pays no extra query.
 */
export async function assertWholePackageQuantities(
  entries: Array<{ productId: string; quantity: number }>,
  conn?: any,
): Promise<void> {
  const fractional = entries.filter(
    (e) => e.productId && Number.isFinite(Number(e.quantity)) && !Number.isInteger(Number(e.quantity)),
  );
  if (fractional.length === 0) return;
  const ids = Array.from(new Set(fractional.map((e) => e.productId)));
  const rows = await run(
    `SELECT id FROM products WHERE id IN (?) AND type = 'package' LIMIT 1`,
    [ids],
    conn,
  );
  if (rows.length > 0) throw new Error(PACKAGE_WHOLE_STOCK_MESSAGE);
}

/**
 * The CURRENT cost of one package built from its recipe: Σ component
 * products.cost × recipe quantity × selling-unit factor. NULL when the package
 * has no recipe, or any recipe row's component cost is unknown (or its product
 * or unit is gone) — a partial sum would understate the cost.
 */
export async function packageUnitCostOverride(packageId: string, conn?: any): Promise<number | null> {
  const rows = await run(
    `SELECT COUNT(*) AS n,
            MAX(rc.id IS NULL OR rc.cost IS NULL OR su.id IS NULL) AS unknown,
            SUM(rc.cost * ppc.quantity * su.factor) AS total
       FROM product_package_components ppc
       LEFT JOIN products rc ON rc.id = ppc.component_product_id
       LEFT JOIN product_selling_units su ON su.id = ppc.component_selling_unit_id
      WHERE ppc.package_product_id = ?`,
    [packageId],
    conn,
  );
  const r = rows[0];
  if (!r || Number(r.n) === 0 || Number(r.unknown) === 1 || r.total === null) return null;
  return Number(r.total);
}

/**
 * The unit cost to batch a stock INCREASE at (adjustment, bulk adjustment,
 * stock-count gain). A package's products.cost is NULL by design, so with no
 * typed cost its new wrapped batch would land at 0 ("cost unknown" to FIFO);
 * it is seeded from {@link packageUnitCostOverride} instead.
 *
 * A typed cost (0 included) always wins, a decrease creates no batch, and a
 * non-package returns `typedCost` untouched WITHOUT a query.
 */
export async function packageIncreaseUnitCost(
  product: { id: string; type?: string | null },
  quantity: number,
  typedCost: number | null | undefined,
  conn?: any,
): Promise<number | null> {
  const typed = typedCost === undefined ? null : typedCost;
  if (typed !== null || product?.type !== 'package' || !(Number(quantity) > 0)) return typed;
  return packageUnitCostOverride(product.id, conn);
}

/**
 * Puts back the stock a package sale line took, read from its
 * sale_item_package_components snapshot — NEVER from the current recipe, so a
 * recipe edited since the sale cannot change what a void or return gives back.
 *
 * Returns false (and writes nothing) when the line has no snapshot rows: it is
 * not a package line, and the caller restores the line's own product as before.
 * That presence check is the ONLY package test — the product's current type is
 * deliberately not consulted, so a pre-feature sale behaves exactly as it did.
 *
 * A snapshot row is the package's OWN (wrapped) part when its
 * component_product_id is the product_id of its parent sale_items row — never
 * the product's current type, never the id suffix. That part goes back to the
 * package's wrapped stock as a batch costed at the per-unit cost it left at
 * (cost_at_sale / quantity_base); with no known cost the batch lands at 0,
 * which FIFO already reads as "cost unknown". Every other row is a
 * counter-assembled component and goes back to that component.
 *
 * Two modes, exactly one of `ratio` / `returnedQty`:
 *  - `ratio` (a void passes 1): every row restores `quantity_base × ratio`.
 *    Voids walk every sale_items row of the sale, return rows included, whose
 *    negative snapshot rows take back what each return restored — so the sum
 *    nets to exactly what is still out, own part included.
 *  - `returnedQty` (a return): the OWN part goes back first — a returned
 *    package is a finished basket. Own takes `min(returnedQty, ownRemaining)`,
 *    ownRemaining = the own quantity sold minus what earlier returns of the
 *    same sale and product already took back (their negative own rows). The
 *    counter rows take the rest in proportion to the counter quantity sold
 *    (rest / counterQty). A line with no own row (fully assembled at the
 *    counter, or sold before packages held stock) keeps the old pure ratio
 *    `returnedQty / line quantity`.
 *
 * A product deleted since the sale is skipped with a warning, the same way
 * processReturnLeg skips a deleted product: its stock cannot be put back, and
 * that must not block the void or return.
 *
 * With `writeNegativeRowsFor` (a return's sale_items id), it also files one
 * negative snapshot row per row it restored (a row restoring nothing is left
 * out) under that id, so reports and a later void net the return out:
 * quantity_base and cost_at_sale scaled exactly like the restore (NULL cost
 * stays NULL — unknown, never 0), batch_source NULL. The own row is filed as
 * `-C0` and the counter rows as `-C1…`, mirroring the sale.
 */
export async function restorePackageComponents(
  conn: any,
  params: {
    originalSaleItemId: string;
    /** Void: restore every row × ratio (1 for a full void). */
    ratio?: number;
    /** Return: packages returned; the own (wrapped) part goes back first. */
    returnedQty?: number;
    movementType: 'adjustment' | 'return';
    referenceId: string;
    note: string;
    writeNegativeRowsFor?: string;
  },
): Promise<boolean> {
  const { originalSaleItemId, ratio, returnedQty, movementType, referenceId, note, writeNegativeRowsFor } = params;

  // Snapshot ids are `${itemId}-C${n}`: order by length first so C10 follows C9.
  const [rows]: any = await conn.query(
    `SELECT pc.component_product_id, pc.component_product_name, pc.selling_unit_id, pc.selling_unit_name,
            pc.selling_unit_factor, pc.quantity_base, pc.cost_at_sale,
            si.product_id AS line_product_id, si.sale_id AS line_sale_id, si.quantity AS line_quantity
       FROM sale_item_package_components pc
       JOIN sale_items si ON si.id = pc.sale_item_id
      WHERE pc.sale_item_id = ?
      ORDER BY CHAR_LENGTH(pc.id), pc.id`,
    [originalSaleItemId],
  );
  if (!rows || rows.length === 0) return false;

  const isOwn = (r: any) => String(r.component_product_id) === String(r.line_product_id);
  const badRatio = (value: unknown) =>
    new Error(`Invalid restore ratio for package line ${originalSaleItemId}: ${value}`);

  // How much of each row to put back, as a fraction num/den of its
  // quantity_base. Kept as a fraction and applied as (value × num) / den, so a
  // whole result stays whole: e.g. 3 × (1 / 3) can land a hair off 1 in
  // floating point, while (3 × 1) / 3 is exactly 1.
  const scale = new Map<any, { num: number; den: number }>();
  const ratioOf = (r: any) => {
    const s = scale.get(r);
    return s ? s.num / s.den : 0;
  };
  const scaled = (value: number, r: any) => {
    const s = scale.get(r) as { num: number; den: number };
    return (value * s.num) / s.den;
  };
  if (returnedQty !== undefined) {
    if (!Number.isFinite(returnedQty) || returnedQty <= 0) throw badRatio(returnedQty);
    const own = rows.filter(isOwn);
    const counter = rows.filter((r: any) => !isOwn(r));
    const lineQty = Number(rows[0].line_quantity);

    if (own.length === 0) {
      // No wrapped part: the pure-ratio behaviour from before packages held stock.
      const pureRatio = returnedQty / lineQty;
      if (!Number.isFinite(pureRatio) || pureRatio <= 0) throw badRatio(pureRatio);
      for (const r of rows) scale.set(r, { num: returnedQty, den: lineQty });
    } else {
      const ownSold = own.reduce((s: number, r: any) => s + Number(r.quantity_base), 0);
      // What earlier returns of this sale and product already took back from
      // the own part: their negative own rows (own = the return line's product).
      // This plain read is only race-free because the CALLER holds
      // `SELECT … FROM sales_transactions WHERE id = ? FOR UPDATE` on the
      // original sale (both return routes do), which serialises concurrent
      // returns of the same sale. A new caller must take that lock too.
      const [prior]: any = await conn.query(
        `SELECT COALESCE(SUM(-pc.quantity_base), 0) AS returned
           FROM sale_item_package_components pc
           JOIN sale_items si ON si.id = pc.sale_item_id
          WHERE si.sale_id = ? AND si.product_id = ? AND si.quantity < 0
            AND pc.component_product_id = si.product_id`,
        [rows[0].line_sale_id, rows[0].line_product_id],
      );
      const ownRemaining = Math.max(ownSold - Number(prior?.[0]?.returned ?? 0), 0);
      // With no counter part to take the rest, the whole return is the own part.
      const ownBack = counter.length === 0 ? returnedQty : Math.min(returnedQty, ownRemaining);
      const rest = returnedQty - ownBack;
      if (ownSold > 0) for (const r of own) scale.set(r, { num: ownBack, den: ownSold });
      if (rest > 0) {
        const counterRatio = rest / (lineQty - ownSold);
        if (!Number.isFinite(counterRatio) || counterRatio <= 0) throw badRatio(counterRatio);
        for (const r of counter) scale.set(r, { num: rest, den: lineQty - ownSold });
      }
    }
  } else {
    if (ratio === undefined || !Number.isFinite(ratio) || ratio <= 0) throw badRatio(ratio);
    for (const r of rows) scale.set(r, { num: ratio, den: 1 });
  }

  const restoring = rows.filter((r: any) => ratioOf(r) > 0 && Number(r.quantity_base) !== 0);

  const productIds = Array.from(new Set(restoring.map((r: any) => String(r.component_product_id))));
  const alive = new Set<string>();
  if (productIds.length > 0) {
    const [existing]: any = await conn.query('SELECT id FROM products WHERE id IN (?)', [productIds]);
    for (const r of existing || []) alive.add(String(r.id));
  }

  // Restore in product-id order, the order checkout locks in, so a void and a
  // concurrent checkout cannot take the same locks in opposite order.
  const byProduct = [...restoring].sort((a: any, b: any) =>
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
    const qty = scaled(Number(r.quantity_base), r);
    if (isOwn(r)) {
      // The wrapped part re-enters stock at the per-unit cost it left at: a
      // positive 'adjustment'/'return' creates the batch at the override. An
      // unknown cost passes none, and the batch lands at the package's NULL
      // products.cost, i.e. 0 — which FIFO reads as "cost unknown".
      const base = Number(r.quantity_base);
      const unitCost =
        r.cost_at_sale === null || r.cost_at_sale === undefined || base === 0
          ? undefined
          : Number(r.cost_at_sale) / base;
      await updateStockAndRecordMovement(
        productId, qty, movementType, referenceId, movementType, note, conn,
        undefined, unitCost, { skipBatchSync: false },
      );
    } else {
      await updateStockAndRecordMovement(productId, qty, movementType, referenceId, movementType, note, conn);
    }
  }

  if (writeNegativeRowsFor && restoring.length > 0) {
    // ONE multi-row insert: a return on a remote DB pays per round trip.
    let n = 0;
    const values = restoring.map((r: any) => {
      return [
        `${writeNegativeRowsFor}-C${isOwn(r) ? 0 : ++n}`,
        writeNegativeRowsFor,
        r.component_product_id,
        r.component_product_name,
        r.selling_unit_id,
        r.selling_unit_name,
        r.selling_unit_factor,
        -scaled(Number(r.quantity_base), r),
        r.cost_at_sale === null || r.cost_at_sale === undefined ? null : -scaled(Number(r.cost_at_sale), r),
        null,
      ];
    });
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
