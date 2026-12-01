/**
 * A package line whose cost was unknown at sale time must not report ₱0 cost
 * (100% margin) forever.
 *
 * sellPackageComponents writes sale_items.cost_at_sale = NULL when any
 * component's cost is unknown — a partial sum would freeze the margin too
 * high. The reports then fell back to `p.cost * factor`, but a package's
 * products.cost is always NULL by design, so the line costed 0 and nothing
 * could ever correct it. lib/cost-of-sale.ts now falls back to the line's
 * component snapshots first: each snapshot's own cost, or its product's
 * CURRENT cost when the snapshot is NULL. Entering the missing cost later
 * therefore heals the report.
 *
 * Runs the real helper SQL against the DB, inside a rolled-back transaction.
 * Ids use the TEST-PKG-CF- prefix.
 */
import assert from 'node:assert/strict';
import { withTransaction } from '../../lib/mysql';
import { processSaleLeg } from '../../lib/pos/process-sale-leg';
import { unitCostExpr, lineCostExpr } from '../../lib/cost-of-sale';

const near = (a: unknown, b: number) => Math.abs(Number(a) - b) < 1e-6;

(async () => {
  await withTransaction(async (connection) => {
    const insProduct = (id: string, name: string, type: string, stock: number, cost: number | null) =>
      connection.query(
        `INSERT INTO products (id, name, sku, stock, cost, price, type, unit_of_measure, earns_points, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 10, ?, 'Piece', 1, NOW(), NOW())`,
        [id, name, `SKU-${id}`, stock, cost, type],
      );
    const insUnit = (id: string, productId: string, factor: number, isBase: number) =>
      connection.query(
        `INSERT INTO product_selling_units (id, product_id, name, factor, cost, price, is_base, created_at, updated_at)
         VALUES (?, ?, 'Piece', ?, NULL, 1, ?, NOW(), NOW())`,
        [id, productId, factor, isBase],
      );
    const insBatch = (id: string, productId: string, qty: number, unitCost: number) =>
      connection.query(
        `INSERT INTO inventory_batches (id, product_id, received_date, quantity_in, quantity_remaining, unit_cost, selling_price, source_type, created_at, updated_at)
         VALUES (?, ?, CURDATE(), ?, ?, ?, 1, 'purchase', NOW(), NOW())`,
        [id, productId, qty, qty, unitCost],
      );
    const insRecipe = (id: string, pkgId: string, compId: string, unitId: string, qty: number, sort: number) =>
      connection.query(
        `INSERT INTO product_package_components (id, package_product_id, component_product_id, component_selling_unit_id, quantity, sort_order)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [id, pkgId, compId, unitId, qty, sort],
      );

    // Package Q = C ×1 (no cost on record, no batch) + D ×2 (₱3 each, batched).
    await insProduct('TEST-PKG-CF-Q', 'CF Unknown Cost Pack', 'package', 0, null);
    await insUnit('TEST-PKG-CF-U-Q', 'TEST-PKG-CF-Q', 1, 1);
    await insProduct('TEST-PKG-CF-C', 'CF Mystery Item', 'standard', 10, null);
    await insUnit('TEST-PKG-CF-U-C', 'TEST-PKG-CF-C', 1, 1);
    await insProduct('TEST-PKG-CF-D', 'CF Known Item', 'standard', 10, 3);
    await insUnit('TEST-PKG-CF-U-D', 'TEST-PKG-CF-D', 1, 1);
    await insBatch('TEST-PKG-CF-BATCH-D', 'TEST-PKG-CF-D', 10, 3);
    await insRecipe('TEST-PKG-CF-R1', 'TEST-PKG-CF-Q', 'TEST-PKG-CF-C', 'TEST-PKG-CF-U-C', 1, 1);
    await insRecipe('TEST-PKG-CF-R2', 'TEST-PKG-CF-Q', 'TEST-PKG-CF-D', 'TEST-PKG-CF-U-D', 2, 2);

    const saleId = 'TEST-PKG-CF-SALE-1';
    await connection.query(
      `INSERT INTO sales_transactions (id, total, created_at, updated_at) VALUES (?, 100, NOW(), NOW())`,
      [saleId],
    );
    const r = await processSaleLeg(connection, {
      item: { id: 'TEST-PKG-CF-Q', name: 'CF Unknown Cost Pack', quantity: 2, price: 50 },
      saleId,
      itemIndex: 0,
      oversellBlock: false,
    });
    // The write side is unchanged: one unknown component -> NULL, never 0.
    assert.equal(r.costAtSale, null, 'write side still snapshots NULL for the package line');

    const reported = async () => {
      const [rows]: any = await connection.query(
        `SELECT ${unitCostExpr('si', 'p', { hasCostAtSale: true })} AS unit_cost,
                ${lineCostExpr('si', 'p', { hasCostAtSale: true })} AS line_cost
           FROM sale_items si
           LEFT JOIN products p ON p.id = si.product_id
          WHERE si.id = ?`,
        [r.itemId],
      );
      return { unit: Number(rows[0].unit_cost), line: Number(rows[0].line_cost) };
    };

    // D's snapshot is the line total 2 packages × 2 × ₱3 = ₱12; C contributes 0.
    // Per selling unit (one package): 12 / 2 = 6. Never 0 overall.
    const before = await reported();
    assert.ok(near(before.unit, 6), `unknown component counts 0, known ones count: expected 6, got ${before.unit}`);
    assert.ok(near(before.line, 12), `line cost 2 × 6 = 12, got ${before.line}`);

    // Entering C's cost later heals the line: C's NULL snapshot now uses
    // its current products.cost × the base units drawn (2 × ₱5 = ₱10).
    await connection.query(`UPDATE products SET cost = 5 WHERE id = 'TEST-PKG-CF-C'`);
    const after = await reported();
    assert.ok(near(after.unit, 11), `healed unit cost (10 + 12) / 2 = 11, got ${after.unit}`);
    assert.ok(near(after.line, 22), `healed line cost 22, got ${after.line}`);

    // A known snapshot stays frozen: editing D's cost moves nothing.
    await connection.query(`UPDATE products SET cost = 99 WHERE id = 'TEST-PKG-CF-D'`);
    assert.ok(near((await reported()).unit, 11), 'a component snapshot that exists is never re-costed');

    // A plain (non-package) line with a NULL snapshot still follows p.cost × factor.
    await insProduct('TEST-PKG-CF-PLAIN', 'CF Plain', 'standard', 10, 4);
    await insUnit('TEST-PKG-CF-U-PLAIN', 'TEST-PKG-CF-PLAIN', 1, 1);
    await connection.query(
      `INSERT INTO sale_items (id, sale_id, product_id, product_name, quantity, price, cost_at_sale, selling_unit_factor, created_at)
       VALUES ('TEST-PKG-CF-PLAIN-LINE', ?, 'TEST-PKG-CF-PLAIN', 'CF Plain', 3, 10, NULL, 6, NOW())`,
      [saleId],
    );
    const [plain]: any = await connection.query(
      `SELECT ${unitCostExpr('si', 'p', { hasCostAtSale: true })} AS unit_cost
         FROM sale_items si LEFT JOIN products p ON p.id = si.product_id
        WHERE si.id = 'TEST-PKG-CF-PLAIN-LINE'`,
    );
    assert.ok(near(plain[0].unit_cost, 24), `non-package fallback unchanged: 4 × 6 = 24, got ${plain[0].unit_cost}`);

    throw new Error('__TEST_ROLLBACK__');
  }).catch((e: any) => {
    if (e.message !== '__TEST_ROLLBACK__') throw e;
  });

  console.log('✓ package-cost-fallback: an unknown component cost no longer reports ₱0 forever');
})().catch((e) => {
  console.error('Test failed:', e);
  process.exit(1);
});
