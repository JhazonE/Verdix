import mysql from 'mysql2/promise';
import { baseQuantity, getBaseUnit, type SellingUnit } from '../selling-units';
import { updateStockAndRecordMovement } from '../stock-movements';
import { deductFromBatches } from '../batch-deduction';
import { resolveCostAtSale } from '../selling-unit-cost';
import { isService, isPackage } from '../product-type';
import { toCents } from '../line-allocation';
import { productUnavailableMessage } from '../product-availability';
import {
  componentQtyBase, packageBlockingComponent, packageWholeQuantityMessage, splitPackageSale,
  type PackageComponent,
} from '../package-components';
import { loadPackageComponents } from '../package-components-db';

function lineNetCents(item: SaleLegItem): number {
  const gross = Number(item.price) * Number(item.quantity);
  return toCents(gross - (gross * (Number(item.discount) || 0)) / 100);
}

export interface SaleLegItem {
  id: string;
  name: string;
  quantity: number;
  price: number;
  discount?: number;
  sellingUnitId?: string | null;
  sellingUnitName?: string | null;
  sellingUnitFactor?: number | null;
  /**
   * The price level a cashier deliberately picked for this line in the POS
   * Edit Price dialog. Absent on an ordinary line, which is priced by the
   * cart-wide level or a quantity tier.
   *
   * The NAME is carried alongside the id and stored denormalised, exactly as
   * `sellingUnitName` is: a level later renamed or deleted must not change
   * what a filed receipt meant.
   */
  priceLevelId?: string | null;
  priceLevelName?: string | null;
  /**
   * The line's net amount, centavo-exact, as allocated against the sale total
   * by lib/line-allocation.ts. When absent (a single-line caller) it is the
   * line's own net rounded the way the column would round it.
   */
  lineTotal?: number;
  /**
   * VAT removed from a statutory VAT-exempt line (lib/line-money.ts). Only
   * /api/pos/checkout sets it, together with `lineTotal`.
   */
  vatExemption?: number;
}

export interface SaleLegResult {
  itemId: string;
  unitId: string | null;
  unitName: string | null;
  factor: number;
  costAtSale: number | null;
  batchSource: string | null;
  isServiceItem: boolean;
  /** A package line: its components were deducted, not the package itself. */
  isPackageItem: boolean;
}

/**
 * Sells one line: resolves its selling unit, runs FIFO batch costing, writes
 * the sale_items row, and deducts stock.
 *
 * Extracted from app/api/pos/checkout/route.ts's per-item loop so
 * /api/sales/exchanges can sell the replacement item through the exact same
 * batch-costing path as a normal checkout. Deliberately excludes loyalty
 * points accrual — checkout/route.ts still owns that separately, since the
 * exchange's sale leg must not earn points (spec: no loyalty on exchange v1).
 */
export async function processSaleLeg(
  connection: mysql.PoolConnection,
  params: {
    item: SaleLegItem;
    saleId: string;
    itemIndex: number;
    oversellBlock: boolean;
    /**
     * Rows a caller selling a whole cart has already fetched in bulk, so this
     * function doesn't repeat a round trip per line. Both are optional and
     * purely a latency optimisation: when a map is absent, or simply has no
     * entry for this product, the per-item query below runs exactly as before.
     * Callers selling a single line (exchanges) pass neither.
     */
    prefetched?: {
      products?: Map<string, any>;
      baseUnits?: Map<string, SellingUnit>;
      /**
       * Package recipes, keyed by package id. Checkout loads these BEFORE its
       * up-front lock (the component ids must be in that lock set) and passes
       * the same map here, so the components deducted are exactly the ones
       * locked. A miss falls back to a single-package load.
       */
      packageComponents?: Map<string, PackageComponent[]>;
    };
  }
): Promise<SaleLegResult> {
  const { item, saleId, itemIndex, oversellBlock, prefetched } = params;
  const itemId = `${saleId}-ITEM-${itemIndex + 1}`;

  let soldProd = prefetched?.products?.get(String(item.id));
  if (!soldProd) {
    const [soldProdResult]: any = await connection.query(`
      SELECT
        p.id, p.parent_id, p.unit_of_measure, p.name, p.stock, p.type, p.cost,
        c.markup_percentage, p.category, p.earns_points
      FROM products p
      LEFT JOIN categories c ON p.category = c.name
      WHERE p.id = ?
    `, [item.id]);
    soldProd = soldProdResult?.[0];
  }
  const itemIsService = soldProd ? isService(soldProd) : false;
  const itemIsPackage = soldProd ? isPackage(soldProd) : false;

  let unitId: string | null = item.sellingUnitId ?? null;
  let unitName: string | null = item.sellingUnitName ?? null;
  let factor = Number(item.sellingUnitFactor ?? 0);
  // Set when the line's unit was resolved FROM the base unit (so a package's
  // own-part snapshot can reuse it without another lookup).
  let resolvedBase: SellingUnit | null = null;

  if (soldProd && !itemIsService) {
    if (!unitId || !Number.isFinite(factor) || factor <= 0) {
      // A prefetched miss is NOT proof of absence (the caller may simply not
      // have asked for this product), so fall back to the single-row lookup
      // before concluding the product has no base unit — that conclusion
      // throws and must never be reached on a cache miss alone.
      const base =
        prefetched?.baseUnits?.get(String(soldProd.id)) ??
        (await getBaseUnit(soldProd.id, connection));
      if (!base) {
        throw new Error(
          `Product ${soldProd.id} has no base selling unit — cannot record this sale.`
        );
      }
      unitId = base.id;
      unitName = base.name;
      factor = base.factor;
      resolvedBase = base;
    }
  } else if (!Number.isFinite(factor) || factor <= 0) {
    unitId = unitId ?? null;
    unitName = unitName ?? null;
    factor = 1;
  }

  const soldQty = Number(item.quantity);
  if (!Number.isFinite(soldQty)) {
    throw new Error(`Invalid quantity for product ${item.id}: ${item.quantity}`);
  }
  const qtyInBase = baseQuantity(soldQty, factor);

  let costAtSale: number | null = null;
  let batchSource: string | null = null;

  if (itemIsService) {
    // Same rule as the batch path: NULL when no cost is on record, never 0.
    // Services are created with a cost precisely so this snapshot is real,
    // but a row predating that rule must stay correctable rather than freeze
    // at 100% margin.
    costAtSale = soldProd?.cost != null ? parseFloat(soldProd.cost) : null;
    batchSource = null;
  } else if (itemIsPackage) {
    // A package line is deducted below by sellPackage, AFTER the sale_items
    // row exists (the snapshot rows reference it): its own wrapped stock
    // first, the rest from its components; its cost is set from those parts.
    // batch_source stays NULL on the package line — each snapshot row carries
    // its own split.
  } else {
    try {
      const deduction = await deductFromBatches(item.id, qtyInBase, oversellBlock, connection as any);
      // NULL, not 0, when no cost was on record: 0 would snapshot "this was
      // free" and permanently fix the line at 100% margin, since the reports
      // only fall back to products.cost for a NULL snapshot. Leaving it NULL
      // lets a cost entered later apply to these lines — and once a real cost
      // IS captured here, the snapshot is frozen and later edits cannot move it.
      // A non-base unit's TYPED cost wins over FIFO — see lib/selling-unit-cost.ts.
      costAtSale = await resolveCostAtSale(deduction, factor, unitId, connection);
      batchSource = JSON.stringify(deduction.splits);
    } catch (batchErr: any) {
      if (batchErr.message && batchErr.message.startsWith('Batch stock exhausted')) {
        throw batchErr;
      }
      console.warn('[BatchCosting] Could not deduct batch (migration pending?):', batchErr.message);
    }
  }

  // `price` is the discounted price PER UNIT, rounded by its DECIMAL(10,2)
  // column — so price × quantity can sit a centavo off the amount actually
  // charged for the line (₱12.99 at 20% off is 10.392 a unit: stored 10.39,
  // × 5 = 51.95, but the line was 51.96). `line_total` records the charged
  // amount itself; revenue readers use it via lib/sale-item-revenue.ts.
  const lineTotal = item.lineTotal ?? lineNetCents(item) / 100;

  await connection.query(`
    INSERT INTO sale_items (
      id, sale_id, product_id, product_name, quantity, price, line_total, cost_at_sale, batch_source,
      selling_unit_id, selling_unit_name, selling_unit_factor,
      price_level_id, price_level_name, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
  `, [
    itemId,
    saleId,
    item.id,
    item.name,
    item.quantity,
    // On a VAT-exempt line the percentage applies to the VAT-exclusive price,
    // so the per-unit price comes from the amount charged.
    (item.vatExemption ?? 0) > 0
      ? lineTotal / Number(item.quantity)
      : item.price * (1 - (item.discount || 0) / 100),
    lineTotal,
    costAtSale,
    batchSource,
    unitId,
    unitName,
    factor,
    // NULL on an ordinary line. An id with no resolvable name still writes
    // the id rather than failing the sale — a half-known record beats a lost
    // one, and the sale must never fail over a label.
    item.priceLevelId ?? null,
    item.priceLevelName ?? null,
  ]);

  if (itemIsPackage) {
    const packageId = String(soldProd.id);
    costAtSale = await sellPackage(connection, {
      packageId,
      packageName: item.name,
      itemId,
      saleId,
      packageQty: qtyInBase,
      lineQty: soldQty,
      wrappedStockHint: Number(soldProd.stock) || 0,
      ownUnit: async () => {
        if (resolvedBase) return resolvedBase;
        const base = prefetched?.baseUnits?.get(packageId) ?? (await getBaseUnit(packageId, connection));
        if (!base) {
          throw new Error(`Product ${packageId} has no base selling unit — cannot record this sale.`);
        }
        return base;
      },
      oversellBlock,
      prefetched: prefetched?.packageComponents,
    });
  } else if (soldProd && !itemIsService) {
    await updateStockAndRecordMovement(
      soldProd.id,
      -qtyInBase,
      'sale',
      saleId,
      'sale',
      `POS Sale: ${saleId}${factor !== 1 ? ` (${soldQty} × ${unitName})` : ''}`,
      connection
    );
  }

  return {
    itemId, unitId, unitName, factor, costAtSale, batchSource,
    isServiceItem: itemIsService,
    isPackageItem: itemIsPackage,
  };
}

/**
 * Sells a package line of `packageQty` packages. Wrapped (pre-assembled) stock
 * sells first; only the remainder is assembled at the counter from components:
 *
 *  1. fromStock = min(Q, max(W, 0)) is deducted from the package's OWN batches
 *     (FIFO) and stock, and snapshotted as row `-C0` naming the package itself.
 *  2. fromComponents = Q − fromStock deducts every component through the same
 *     FIFO + stock movement path a standard line uses, one snapshot row each
 *     (`-C1…`, unchanged from before packages had stock).
 *
 * The snapshot rows are what voids and returns restore from, so both parts go
 * back where they came from through the one mechanism.
 *
 * Returns the line's cost PER SELLING UNIT (sale_items.cost_at_sale is per
 * unit, like price): both parts' line totals summed, divided by the line
 * quantity. NULL when any part's cost is unknown — a partial sum would
 * understate the cost and freeze the margin too high (see the 0-vs-NULL rule).
 */
async function sellPackage(
  connection: mysql.PoolConnection,
  p: {
    packageId: string;
    packageName: string;
    itemId: string;
    saleId: string;
    /** Packages sold, in the package's base units. */
    packageQty: number;
    /** The line quantity, in the selling unit the line was sold in. */
    lineQty: number;
    /**
     * products.stock of the package from the row processSaleLeg already has
     * (checkout's locked prefetch). Re-checked below against a locked read.
     */
    wrappedStockHint: number;
    /** The package's base selling unit, for the own-part snapshot row. */
    ownUnit: () => Promise<SellingUnit>;
    oversellBlock: boolean;
    prefetched?: Map<string, PackageComponent[]>;
  },
): Promise<number | null> {
  // Whole packages only (checkout refuses this first; this backstops any
  // other caller): a return restores whole packages.
  if (!Number.isInteger(p.packageQty)) {
    const err: any = new Error(packageWholeQuantityMessage(p.packageName));
    err.productUnavailable = true;
    throw err;
  }

  // Wrapped stock W. The hint comes from the prefetched row, which can be
  // STALE within one checkout: the same package on two cart lines shares one
  // prefetched row, so line 2 would still see the stock line 1 just sold.
  // Re-read it under the row lock (checkout already holds it, so this cannot
  // block or deadlock). Within a sale, stock only ever goes DOWN, so a hint of
  // 0 or less already proves fromStock = 0 and the read is skipped — a package
  // with no wrapped stock makes exactly the queries it made before.
  let wrapped = p.wrappedStockHint;
  if (wrapped > 0) {
    const [rows]: any = await connection.query(
      'SELECT stock FROM products WHERE id = ? FOR UPDATE',
      [p.packageId],
    );
    wrapped = Number(rows?.[0]?.stock) || 0;
  }
  const { fromStock, fromComponents } = splitPackageSale(p.packageQty, wrapped);

  // The component checks apply ONLY to the counter-assembled part — a sale
  // fully covered by wrapped stock needs no recipe and no component. All run
  // BEFORE anything is deducted.
  let components: PackageComponent[] = [];
  let qtyBases: number[] = [];
  if (fromComponents > 0) {
    components =
      p.prefetched?.get(p.packageId) ??
      (await loadPackageComponents([p.packageId], connection)).get(p.packageId) ??
      [];

    // Fail closed: a package with no recipe would sell while deducting nothing.
    if (components.length === 0) {
      throw new Error(`Package ${p.packageName} has no components — cannot record this sale.`);
    }
    // Checkout already refuses these inside its locks; this guards any other
    // caller. An orphaned recipe row (deleted product or unit) is reported as
    // Unavailable by loadPackageComponents, so it lands here too.
    const blocking = packageBlockingComponent(components);
    if (blocking) {
      const err: any = new Error(productUnavailableMessage(blocking));
      err.productUnavailable = true;
      throw err;
    }
    // Fail closed: a component that draws nothing (a quantity that rounded to
    // 0, a corrupt row) would sell the package while leaving that component's
    // stock untouched.
    qtyBases = components.map((c) => componentQtyBase(c, fromComponents));
    for (let n = 0; n < components.length; n++) {
      if (!(Number.isFinite(qtyBases[n]) && qtyBases[n] > 0)) {
        throw new Error(
          `Package ${p.packageName}: component ${components[n].componentName} draws no stock (quantity ${components[n].quantity}) — cannot record this sale.`,
        );
      }
    }
  }

  let totalCost: number | null = 0;

  // --- 1. the package's own (wrapped) stock -----------------------------------
  if (fromStock > 0) {
    const unit = await p.ownUnit();
    let ownCost: number | null = null;
    let ownBatchSource: string | null = null;
    try {
      const deduction = await deductFromBatches(p.packageId, fromStock, p.oversellBlock, connection as any);
      // Per BASE unit (a package is sold at factor 1), × packages drawn = the line total.
      const perBase = await resolveCostAtSale(deduction, 1, null, connection);
      ownCost = perBase == null ? null : perBase * fromStock;
      ownBatchSource = JSON.stringify(deduction.splits);
    } catch (batchErr: any) {
      if (batchErr.message && batchErr.message.startsWith('Batch stock exhausted')) {
        throw new Error(
          `Batch stock exhausted for ${p.packageName} (wrapped package stock): ${batchErr.message}`
        );
      }
      console.warn('[BatchCosting] Could not deduct batch (migration pending?):', batchErr.message);
    }

    // The batches were drawn above; skipBatchSync keeps any future batch sync
    // on 'sale' movements from deducting them a second time.
    await updateStockAndRecordMovement(
      p.packageId,
      -fromStock,
      'sale',
      p.saleId,
      'sale',
      `POS Sale: ${p.saleId} (wrapped Package: ${p.packageName})`,
      connection,
      undefined,
      undefined,
      { skipBatchSync: true },
    );

    await connection.query(
      `INSERT INTO sale_item_package_components (
         id, sale_item_id, component_product_id, component_product_name,
         selling_unit_id, selling_unit_name, selling_unit_factor,
         quantity_base, cost_at_sale, batch_source
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        `${p.itemId}-C0`,
        p.itemId,
        p.packageId,
        p.packageName,
        unit.id,
        unit.name,
        1,
        fromStock,
        ownCost,
        ownBatchSource,
      ]
    );

    totalCost = ownCost;
  }

  // --- 2. the counter-assembled remainder, from components ---------------------
  for (let n = 0; n < components.length; n++) {
    const c = components[n];
    const qtyBase = qtyBases[n];

    // Same error semantics as a standard line: an exhausted batch under
    // oversell-block fails the sale; any other batch error is logged and the
    // cost left unknown. The rethrow names the component (deductFromBatches
    // only knows its id) and keeps the prefix callers recognise.
    let componentCost: number | null = null;
    let componentBatchSource: string | null = null;
    try {
      const deduction = await deductFromBatches(c.componentProductId, qtyBase, p.oversellBlock, connection as any);
      // Per BASE unit (factor 1, no unit), × the base units drawn = the line total.
      const perBase = await resolveCostAtSale(deduction, 1, null, connection);
      componentCost = perBase == null ? null : perBase * qtyBase;
      componentBatchSource = JSON.stringify(deduction.splits);
    } catch (batchErr: any) {
      if (batchErr.message && batchErr.message.startsWith('Batch stock exhausted')) {
        throw new Error(
          `Batch stock exhausted for ${c.componentName} (in package ${p.packageName}): ${batchErr.message}`
        );
      }
      console.warn('[BatchCosting] Could not deduct batch (migration pending?):', batchErr.message);
    }

    await updateStockAndRecordMovement(
      c.componentProductId,
      -qtyBase,
      'sale',
      p.saleId,
      'sale',
      `POS Sale: ${p.saleId} (Package: ${p.packageName})`,
      connection
    );

    await connection.query(
      `INSERT INTO sale_item_package_components (
         id, sale_item_id, component_product_id, component_product_name,
         selling_unit_id, selling_unit_name, selling_unit_factor,
         quantity_base, cost_at_sale, batch_source
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        `${p.itemId}-C${n + 1}`,
        p.itemId,
        c.componentProductId,
        c.componentName,
        c.sellingUnitId,
        c.sellingUnitName,
        c.factor,
        qtyBase,
        componentCost,
        componentBatchSource,
      ]
    );

    totalCost = totalCost == null || componentCost == null ? null : totalCost + componentCost;
  }

  const perUnit = totalCost != null && p.lineQty !== 0 ? totalCost / p.lineQty : null;
  await connection.query('UPDATE sale_items SET cost_at_sale = ? WHERE id = ?', [perUnit, p.itemId]);
  return perUnit;
}
