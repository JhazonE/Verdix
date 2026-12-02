/**
 * Package assembly: turning components into wrapped package stock, and back.
 * Server-only — imports lib/mysql. See
 * docs/superpowers/specs/2026-12-02-package-assembly-design.md.
 *
 *  - assemblePackage    deducts N × recipe from each component (FIFO), adds N
 *                       to the package's own stock as ONE new inventory_batches
 *                       row costed at the components' FIFO cost per package.
 *  - disassemblePackage takes N from the package (FIFO on its batches) and puts
 *                       back exactly what each consumed batch was assembled
 *                       from, at the cost recorded then.
 *
 * Both run on the CALLER's transaction connection and take every product row
 * lock they need in ONE id-ordered `SELECT ... ORDER BY id FOR UPDATE` before
 * any write — the same order checkout locks in, so an assembly and a sale of
 * one of its components queue rather than deadlock. Both also run inside a
 * SAVEPOINT: a refusal or failure part-way (a write failing for the second
 * component after the first one already moved) is undone back to exactly
 * where the caller was, so "refused" always means "nothing written", whether
 * or not the caller then rolls its own transaction back.
 */
import mysql from 'mysql2/promise';
import { v4 as uuidv4 } from 'uuid';
import { query } from './mysql';
import { componentQtyBase, packageBlockingComponent, type PackageComponent } from './package-components';
import { loadPackageComponents } from './package-components-db';
import { deductFromBatches } from './batch-deduction';
import { resolveCostAtSale } from './selling-unit-cost';
import { updateStockAndRecordMovement } from './stock-movements';
import { generateBatchId } from './batch-utils';
import { isPackage } from './product-type';

export interface AssemblyResult {
  logId: string;
  quantity: number;
  /** Per package; NULL when any component's cost was unknown. */
  unitCost: number | null;
}

export interface AssemblyLogComponentRow {
  componentProductId: string;
  componentName: string;
  /** Line total in base units for the whole log, positive. */
  quantityBase: number;
  /** Line total; NULL when unknown. */
  cost: number | null;
}

export interface AssemblyLogRow {
  id: string;
  packageProductId: string;
  direction: 'assemble' | 'disassemble';
  quantity: number;
  unitCost: number | null;
  batchId: string | null;
  notes: string | null;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
  components: AssemblyLogComponentRow[];
}

/** A refusal worth showing the user verbatim. Nothing was written. */
export class PackageAssemblyError extends Error {}

interface AssemblyParams {
  packageId: string;
  quantity: number;
  userId: string;
  notes?: string;
}

const SAVEPOINT = 'pkg_assembly';

function wholeQuantity(quantity: unknown): number {
  const q = Number(quantity);
  if (!Number.isInteger(q) || q <= 0) {
    throw new PackageAssemblyError('Quantity must be a whole number greater than 0.');
  }
  return q;
}

/** Runs `fn` inside a savepoint: undone to the savepoint on any throw. */
async function atomically<T>(conn: mysql.PoolConnection, fn: () => Promise<T>): Promise<T> {
  await conn.query(`SAVEPOINT ${SAVEPOINT}`);
  try {
    const result = await fn();
    await conn.query(`RELEASE SAVEPOINT ${SAVEPOINT}`);
    return result;
  } catch (e) {
    try {
      await conn.query(`ROLLBACK TO SAVEPOINT ${SAVEPOINT}`);
    } catch (rollbackErr) {
      console.error('[PackageAssembly] Savepoint rollback failed:', rollbackErr);
    }
    throw e;
  }
}

/**
 * The ONE id-ordered lock statement. Returns the locked rows keyed by id: a
 * locking read sees the latest committed figures, whatever snapshot an earlier
 * plain read in this transaction established, so stock checks use these rows.
 */
async function lockProducts(conn: mysql.PoolConnection, ids: string[]): Promise<Map<string, any>> {
  const sorted = Array.from(new Set(ids)).sort();
  const [rows]: any = await conn.query(
    `SELECT id, name, type, stock, cost, price, availability
       FROM products WHERE id IN (?) ORDER BY id FOR UPDATE`,
    [sorted],
  );
  return new Map((rows || []).map((r: any) => [String(r.id), r]));
}

function requirePackage(locked: Map<string, any>, packageId: string): any {
  const pkg = locked.get(packageId);
  if (!pkg) throw new PackageAssemblyError('That package no longer exists.');
  if (!isPackage(pkg)) throw new PackageAssemblyError(`${pkg.name} is not a package.`);
  return pkg;
}

/**
 * Inserts the package's wrapped batch and returns its id. Done here rather than
 * through updateStockAndRecordMovement's automatic batch because that one
 * neither returns its id nor surfaces a failure (it only logs it), and the log
 * row must point at the batch for disassembly to unwind it. Retries the rare
 * collision of the random 6-digit batch id; a failed INSERT undoes only itself.
 */
async function insertPackageBatch(
  conn: mysql.PoolConnection,
  packageId: string,
  quantity: number,
  unitCost: number,
  sellingPrice: number,
  notes: string,
): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    const batchId = generateBatchId();
    try {
      await conn.query(
        `INSERT INTO inventory_batches
           (id, product_id, received_date, quantity_in, quantity_remaining, unit_cost, selling_price, source_type, notes)
         VALUES (?, ?, CURDATE(), ?, ?, ?, ?, 'adjustment', ?)`,
        [batchId, packageId, quantity, quantity, unitCost, sellingPrice, notes.slice(0, 255)],
      );
      return batchId;
    } catch (e: any) {
      if (e?.code === 'ER_DUP_ENTRY' && attempt < 5) continue;
      throw e;
    }
  }
}

async function writeLog(
  conn: mysql.PoolConnection,
  log: {
    id: string;
    packageId: string;
    direction: 'assemble' | 'disassemble';
    quantity: number;
    unitCost: number | null;
    batchId: string | null;
    notes?: string;
    userId: string;
    components: AssemblyLogComponentRow[];
  },
): Promise<void> {
  await conn.query(
    `INSERT INTO package_assembly_logs
       (id, package_product_id, direction, quantity, unit_cost, batch_id, notes, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      log.id, log.packageId, log.direction, log.quantity, log.unitCost, log.batchId,
      log.notes?.trim() ? log.notes.trim() : null, log.userId || null,
    ],
  );
  if (log.components.length === 0) return;
  await conn.query(
    `INSERT INTO package_assembly_log_components
       (id, log_id, component_product_id, component_name, quantity_base, cost)
     VALUES ?`,
    [log.components.map((c, i) => [
      `${log.id}-C${i + 1}`, log.id, c.componentProductId, c.componentName, c.quantityBase, c.cost,
    ])],
  );
}

const plusOrNull = (a: number | null, b: number | null) => (a == null || b == null ? null : a + b);

/**
 * Assembles `quantity` whole packages from their components. Must run inside
 * the caller's transaction. Throws PackageAssemblyError (nothing written) when
 * the product is not a package, its recipe is empty, a component is
 * Unavailable or orphaned, or a component's products.stock is short. Batch
 * records that fall short of products.stock do NOT refuse: the uncovered part
 * is costed at products.cost (deductFromBatches' fallback), as a sale is.
 */
export async function assemblePackage(
  conn: mysql.PoolConnection,
  p: AssemblyParams,
): Promise<AssemblyResult> {
  const quantity = wholeQuantity(p.quantity);
  const packageId = String(p.packageId);

  return atomically(conn, async () => {
    // Recipe first (its component ids decide the lock set), then the lock.
    const recipe = (await loadPackageComponents([packageId], conn)).get(packageId) ?? [];
    const locked = await lockProducts(conn, [packageId, ...recipe.map((c) => c.componentProductId)]);
    const pkg = requirePackage(locked, packageId);
    if (recipe.length === 0) {
      throw new PackageAssemblyError(`${pkg.name} has no contents set up, so it cannot be assembled.`);
    }

    // Overlay the LOCKED (fresh) stock and availability onto the recipe rows.
    // An orphaned row stays Unavailable with 0 stock, as loaded.
    const components: PackageComponent[] = recipe.map((c) => {
      const row = locked.get(String(c.componentProductId));
      return row
        ? { ...c, componentName: row.name, stock: Number(row.stock ?? 0), availability: row.availability ?? null }
        : c;
    });

    const blocking = packageBlockingComponent(components);
    if (blocking) {
      throw new PackageAssemblyError(
        `${blocking} is marked unavailable (or no longer exists), so ${pkg.name} cannot be assembled.`,
      );
    }

    const qtyBases = components.map((c) => componentQtyBase(c, quantity));
    components.forEach((c, n) => {
      if (!(Number.isFinite(qtyBases[n]) && qtyBases[n] > 0)) {
        throw new PackageAssemblyError(
          `${c.componentName} draws no stock in this package (quantity ${c.quantity}). Fix the package contents first.`,
        );
      }
      if (c.stock < qtyBases[n]) {
        throw new PackageAssemblyError(
          `Not enough ${c.componentName} to assemble ${quantity}: needs ${qtyBases[n]}, only ${c.stock} in stock.`,
        );
      }
    });

    const logId = `pal_${uuidv4()}`;
    const logComponents: AssemblyLogComponentRow[] = [];
    let total: number | null = 0;

    for (let n = 0; n < components.length; n++) {
      const c = components[n];
      const qtyBase = qtyBases[n];
      // oversellBlock = false: the products.stock check above is the refusal.
      // Stock whose batch records fall short (legacy / imported stock with no
      // batch rows) is costed at the products.cost fallback, exactly as a sale
      // with the default setting is — blocking here would make assembly
      // impossible for any store whose component stock predates batches.
      const deduction = await deductFromBatches(c.componentProductId, qtyBase, false, conn);
      // Per BASE unit (factor 1, no unit) × base units drawn = the line total.
      const perBase = await resolveCostAtSale(deduction, 1, null, conn);
      const lineCost = perBase == null ? null : perBase * qtyBase;

      await updateStockAndRecordMovement(
        c.componentProductId, -qtyBase, 'adjustment', logId, 'adjustment',
        `Assembled into ${pkg.name}`, conn, undefined, undefined, { skipBatchSync: true },
      );

      logComponents.push({
        componentProductId: c.componentProductId,
        componentName: c.componentName,
        quantityBase: qtyBase,
        cost: lineCost,
      });
      total = plusOrNull(total, lineCost);
    }

    const unitCost = total == null ? null : total / quantity;

    await updateStockAndRecordMovement(
      packageId, quantity, 'adjustment', logId, 'adjustment', 'Assembled',
      conn, undefined, undefined, { skipBatchSync: true },
    );
    // Unknown cost -> a 0 'adjustment' batch, which deductFromBatches reads as
    // "cost unknown" (never as free). The log keeps the honest NULL.
    const batchId = await insertPackageBatch(
      conn, packageId, quantity, unitCost ?? 0, Number(pkg.price ?? 0),
      `Assembled ${quantity} ${pkg.name} (${logId})`,
    );

    await writeLog(conn, {
      id: logId, packageId, direction: 'assemble', quantity, unitCost, batchId,
      notes: p.notes, userId: p.userId, components: logComponents,
    });

    return { logId, quantity, unitCost };
  });
}

/**
 * Disassembles `quantity` whole packages back into components. Must run inside
 * the caller's transaction. Throws PackageAssemblyError (nothing written) when
 * the product is not a package or `quantity` exceeds its wrapped stock.
 *
 * What comes back is decided per consumed package batch:
 *  - a batch an assembly created: that assembly's recorded components, scaled
 *    by (taken / assembled), at the recorded per-unit cost — never the current
 *    recipe, so a recipe edited since cannot change what an unwrap returns;
 *  - any other batch (stock added by an adjustment or count): the CURRENT
 *    recipe at each component's current products.cost.
 */
export async function disassemblePackage(
  conn: mysql.PoolConnection,
  p: AssemblyParams,
): Promise<AssemblyResult> {
  const quantity = wholeQuantity(p.quantity);
  const packageId = String(p.packageId);

  return atomically(conn, async () => {
    const recipe = (await loadPackageComponents([packageId], conn)).get(packageId) ?? [];

    // Components of every assembly whose batch still has stock: a superset of
    // what FIFO can consume below, so they all join the one up-front lock.
    const [openLogComponents]: any = await conn.query(
      `SELECT DISTINCT lc.component_product_id AS id
         FROM package_assembly_logs l
         JOIN inventory_batches b ON b.id = l.batch_id AND b.product_id = l.package_product_id
         JOIN package_assembly_log_components lc ON lc.log_id = l.id
        WHERE l.package_product_id = ? AND l.direction = 'assemble' AND b.quantity_remaining > 0`,
      [packageId],
    );
    const lockIds = [
      packageId,
      ...recipe.map((c) => String(c.componentProductId)),
      ...(openLogComponents || []).map((r: any) => String(r.id)),
    ];
    const locked = await lockProducts(conn, lockIds);
    const pkg = requirePackage(locked, packageId);

    const wrapped = Number(pkg.stock ?? 0);
    if (quantity > wrapped) {
      throw new PackageAssemblyError(
        wrapped > 0
          ? `Only ${wrapped} ${pkg.name} are wrapped; cannot disassemble ${quantity}.`
          : `${pkg.name} has no wrapped stock to disassemble.`,
      );
    }

    // oversellBlock = false: the wrapped-stock check above is the refusal. Any
    // part not covered by a package batch comes back as a 'fallback' split and
    // is returned from the current recipe at products.cost (see below).
    const deduction = await deductFromBatches(packageId, quantity, false, conn);

    const batchIds = deduction.splits.filter((s) => s.batchId !== 'fallback').map((s) => s.batchId);
    const logsByBatch = new Map<string, { quantity: number; components: any[] }>();
    if (batchIds.length > 0) {
      const [logRows]: any = await conn.query(
        `SELECT l.id, l.batch_id, l.quantity,
                lc.component_product_id, lc.component_name, lc.quantity_base, lc.cost
           FROM package_assembly_logs l
           JOIN package_assembly_log_components lc ON lc.log_id = l.id
          WHERE l.package_product_id = ? AND l.direction = 'assemble' AND l.batch_id IN (?)
          ORDER BY l.created_at, l.id, CHAR_LENGTH(lc.id), lc.id`,
        [packageId, batchIds],
      );
      for (const r of logRows || []) {
        const key = String(r.batch_id);
        let entry = logsByBatch.get(key);
        if (!entry) {
          entry = { quantity: Number(r.quantity), components: [] };
          logsByBatch.set(key, entry);
        }
        entry.components.push(r);
      }
    }

    // What to return, grouped by (component, cost override) so a product gets
    // one batch per distinct cost rather than one per split.
    interface Ret {
      componentProductId: string;
      componentName: string;
      qty: number;
      /** Per base unit; null = no override (products.cost). */
      unitCost: number | null;
      /** Line total for the log; null = unknown. */
      lineCost: number | null;
    }
    const returns = new Map<string, Ret>();
    const add = (id: string, name: string, qty: number, unitCost: number | null, lineCost: number | null) => {
      const key = `${id}\u0000${unitCost ?? 'none'}`;
      const prev = returns.get(key);
      if (prev) {
        prev.qty += qty;
        prev.lineCost = plusOrNull(prev.lineCost, lineCost);
      } else {
        returns.set(key, { componentProductId: id, componentName: name, qty, unitCost, lineCost });
      }
    };

    for (const split of deduction.splits) {
      const log = split.batchId === 'fallback' ? undefined : logsByBatch.get(split.batchId);
      if (log && log.quantity > 0) {
        for (const lc of log.components) {
          const qtyBase = Number(lc.quantity_base);
          // Multiply before dividing: qtyBase × (split / logQty) is inexact
          // (49 × (1/49) = 0.9999999999999999), qtyBase × split / logQty is not.
          const qty = (qtyBase * split.qty) / log.quantity;
          const recorded = lc.cost == null ? null : Number(lc.cost);
          const perUnit = recorded == null || !(qtyBase > 0) ? null : recorded / qtyBase;
          add(String(lc.component_product_id), String(lc.component_name), qty, perUnit,
            recorded == null ? null : (recorded * split.qty) / log.quantity);
        }
      } else {
        if (recipe.length === 0) {
          throw new PackageAssemblyError(
            `${pkg.name} has no contents set up, so its unassembled stock cannot be broken back into components.`,
          );
        }
        for (const c of recipe) {
          const row = locked.get(String(c.componentProductId));
          if (!row) {
            throw new PackageAssemblyError(
              `A component of ${pkg.name} no longer exists, so its stock cannot be returned. Fix the package contents first.`,
            );
          }
          const qty = componentQtyBase(c, split.qty);
          const cost = row.cost == null ? null : Number(row.cost);
          add(String(c.componentProductId), row.name, qty, null, cost == null ? null : cost * qty);
        }
      }
    }

    // Every product about to take stock back must be in the up-front lock. One
    // that is not was either deleted since its assembly (its stock cannot be
    // put back) or joined after the pre-lock read (a concurrent assembly):
    // refuse rather than lose the stock or lock a row out of id order.
    for (const r of returns.values()) {
      if (!locked.has(r.componentProductId)) {
        throw new PackageAssemblyError(
          `${r.componentName} could not be returned to stock: it was deleted, or ${pkg.name} changed while disassembling. Try again.`,
        );
      }
    }

    const logId = `pal_${uuidv4()}`;
    const ordered = [...returns.values()].sort((a, b) => a.componentProductId.localeCompare(b.componentProductId));
    for (const r of ordered) {
      await updateStockAndRecordMovement(
        r.componentProductId, r.qty, 'adjustment', logId, 'adjustment',
        `Disassembled from ${pkg.name}`, conn, undefined, r.unitCost ?? undefined,
      );
    }

    await updateStockAndRecordMovement(
      packageId, -quantity, 'adjustment', logId, 'adjustment', 'Disassembled',
      conn, undefined, undefined, { skipBatchSync: true },
    );

    // One log component row per product (all its costs summed).
    const perProduct = new Map<string, AssemblyLogComponentRow>();
    for (const r of ordered) {
      const prev = perProduct.get(r.componentProductId);
      if (prev) {
        prev.quantityBase += r.qty;
        prev.cost = plusOrNull(prev.cost, r.lineCost);
      } else {
        perProduct.set(r.componentProductId, {
          componentProductId: r.componentProductId,
          componentName: r.componentName,
          quantityBase: r.qty,
          cost: r.lineCost,
        });
      }
    }
    const logComponents = [...perProduct.values()];
    let total: number | null = logComponents.length > 0 ? 0 : null;
    for (const c of logComponents) total = plusOrNull(total, c.cost);
    const unitCost = total == null ? null : total / quantity;

    // batch_id: the oldest package batch this consumed (FIFO's first split).
    const firstBatch = deduction.splits.find((s) => s.batchId !== 'fallback')?.batchId ?? null;

    await writeLog(conn, {
      id: logId, packageId, direction: 'disassemble', quantity, unitCost, batchId: firstBatch,
      notes: p.notes, userId: p.userId, components: logComponents,
    });

    return { logId, quantity, unitCost };
  });
}

/**
 * The package's assembly / disassembly history, newest first, with what each
 * moved. Reads on `conn` when given (a caller's transaction), else the pool.
 */
export async function getAssemblyHistory(
  packageId: string,
  limit = 50,
  conn?: mysql.PoolConnection,
): Promise<AssemblyLogRow[]> {
  const run = async (sql: string, params: any[]): Promise<any[]> => {
    if (conn) {
      const [rows]: any = await conn.query(sql, params);
      return rows;
    }
    return query(sql, params);
  };
  const safeLimit = Math.max(1, Math.min(500, Math.floor(Number(limit) || 50)));

  const logs = await run(
    `SELECT l.id, l.package_product_id, l.direction, l.quantity, l.unit_cost, l.batch_id,
            l.notes, l.created_by, l.created_at, u.display_name AS created_by_name
       FROM package_assembly_logs l
       LEFT JOIN users u ON u.uid COLLATE utf8mb4_0900_ai_ci = l.created_by
      WHERE l.package_product_id = ?
      ORDER BY l.created_at DESC, l.id DESC
      LIMIT ${safeLimit}`,
    [packageId],
  );
  if (logs.length === 0) return [];

  const comps = await run(
    `SELECT log_id, component_product_id, component_name, quantity_base, cost
       FROM package_assembly_log_components
      WHERE log_id IN (?)
      ORDER BY log_id, CHAR_LENGTH(id), id`,
    [logs.map((l: any) => l.id)],
  );
  const byLog = new Map<string, AssemblyLogComponentRow[]>();
  for (const c of comps) {
    const list = byLog.get(String(c.log_id)) ?? [];
    list.push({
      componentProductId: String(c.component_product_id),
      componentName: String(c.component_name),
      quantityBase: Number(c.quantity_base),
      cost: c.cost == null ? null : Number(c.cost),
    });
    byLog.set(String(c.log_id), list);
  }

  return logs.map((l: any) => ({
    id: String(l.id),
    packageProductId: String(l.package_product_id),
    direction: l.direction,
    quantity: Number(l.quantity),
    unitCost: l.unit_cost == null ? null : Number(l.unit_cost),
    batchId: l.batch_id ?? null,
    notes: l.notes ?? null,
    createdBy: l.created_by ?? null,
    createdByName: l.created_by_name ?? null,
    createdAt: l.created_at instanceof Date ? l.created_at.toISOString() : String(l.created_at),
    components: byLog.get(String(l.id)) ?? [],
  }));
}
