/**
 * Voiding and returning a package (bundle) line restores the COMPONENT stock the
 * sale actually took, read from sale_item_package_components — never from the
 * current recipe, and never onto the package product itself (it holds no stock).
 *
 * Ids use the TEST-PKG-VR- prefix so they cannot collide with the other
 * package tests, which run concurrently in their own transactions.
 */
import assert from 'node:assert/strict';
import { withTransaction } from '../../lib/mysql';
import { processSaleLeg } from '../../lib/pos/process-sale-leg';
import { processReturnLeg } from '../../lib/pos/process-return-leg';
import { restorePackageComponents } from '../../lib/package-components-db';

const near = (a: unknown, b: number) => Math.abs(Number(a) - b) < 1e-6;

(async () => {
  await withTransaction(async (connection) => {
    const insProduct = (id: string, name: string, type: string, stock: number, cost: number | null) =>
      connection.query(
        `INSERT INTO products (id, name, sku, stock, cost, price, type, unit_of_measure, earns_points, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 10, ?, 'Piece', 1, NOW(), NOW())`,
        [id, name, `SKU-${id}`, stock, cost, type],
      );
    const insUnit = (id: string, productId: string, name: string, factor: number, isBase: number) =>
      connection.query(
        `INSERT INTO product_selling_units (id, product_id, name, factor, cost, price, is_base, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, 1, ?, NOW(), NOW())`,
        [id, productId, name, factor, isBase],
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
    const insSale = (id: string) =>
      connection.query(
        `INSERT INTO sales_transactions (id, total, created_at, updated_at) VALUES (?, 1, NOW(), NOW())`,
        [id],
      );
    const stockOf = async (id: string) => {
      const [rows]: any = await connection.query('SELECT stock FROM products WHERE id = ?', [id]);
      return Number(rows[0].stock);
    };

    // --- seed: package P = A ×1 piece + B ×1 case (of 12); C is spare -----
    await insProduct('TEST-PKG-VR-P', 'VR Noche Buena', 'package', 0, null);
    await insUnit('TEST-PKG-VR-U-P', 'TEST-PKG-VR-P', 'Piece', 1, 1);
    await insProduct('TEST-PKG-VR-A', 'VR Spaghetti', 'standard', 10, 40);
    await insUnit('TEST-PKG-VR-U-A', 'TEST-PKG-VR-A', 'Piece', 1, 1);
    await insBatch('TEST-PKG-VR-BATCH-A', 'TEST-PKG-VR-A', 10, 40);
    await insProduct('TEST-PKG-VR-B', 'VR Sauce Sachet', 'standard', 24, 2.5);
    await insUnit('TEST-PKG-VR-U-B', 'TEST-PKG-VR-B', 'Piece', 1, 1);
    await insUnit('TEST-PKG-VR-U-BCASE', 'TEST-PKG-VR-B', 'Case', 12, 0);
    await insBatch('TEST-PKG-VR-BATCH-B', 'TEST-PKG-VR-B', 24, 2.5);
    await insProduct('TEST-PKG-VR-C', 'VR Cheese', 'standard', 5, 30);
    await insUnit('TEST-PKG-VR-U-C', 'TEST-PKG-VR-C', 'Piece', 1, 1);
    await insBatch('TEST-PKG-VR-BATCH-C', 'TEST-PKG-VR-C', 5, 30);
    await insRecipe('TEST-PKG-VR-R1', 'TEST-PKG-VR-P', 'TEST-PKG-VR-A', 'TEST-PKG-VR-U-A', 1, 1);
    await insRecipe('TEST-PKG-VR-R2', 'TEST-PKG-VR-P', 'TEST-PKG-VR-B', 'TEST-PKG-VR-U-BCASE', 1, 2);

    // ======================================================================
    // 1. VOID restores the snapshot, not the (since edited) recipe
    // ======================================================================
    const sale1 = 'TEST-PKG-VR-SALE-1';
    await insSale(sale1);
    const sold = await processSaleLeg(connection, {
      item: { id: 'TEST-PKG-VR-P', name: 'VR Noche Buena', quantity: 2, price: 999 },
      saleId: sale1, itemIndex: 0, oversellBlock: true,
    });
    // A plain (non-package) line on the same sale.
    const plain = await processSaleLeg(connection, {
      item: { id: 'TEST-PKG-VR-C', name: 'VR Cheese', quantity: 1, price: 50 },
      saleId: sale1, itemIndex: 1, oversellBlock: true,
    });
    assert.equal(await stockOf('TEST-PKG-VR-A'), 8);
    assert.equal(await stockOf('TEST-PKG-VR-B'), 0);
    assert.equal(await stockOf('TEST-PKG-VR-C'), 4);

    // The store edits the recipe after the sale: A out, C in.
    await connection.query('DELETE FROM product_package_components WHERE id = ?', ['TEST-PKG-VR-R1']);
    await insRecipe('TEST-PKG-VR-R3', 'TEST-PKG-VR-P', 'TEST-PKG-VR-C', 'TEST-PKG-VR-U-C', 1, 3);

    const voidNote = `Voiding POS Sale: ${sale1}`;
    const restored = await restorePackageComponents(connection, {
      originalSaleItemId: sold.itemId,
      ratio: 1,
      movementType: 'adjustment',
      referenceId: sale1,
      note: voidNote,
    });
    assert.equal(restored, true, 'a package line reports it restored its components');
    assert.equal(await stockOf('TEST-PKG-VR-A'), 10, 'A +2: it was in the recipe at sale time');
    assert.equal(await stockOf('TEST-PKG-VR-B'), 24, 'B +24 (2 cases of 12)');
    assert.equal(await stockOf('TEST-PKG-VR-C'), 4, 'C unchanged: added to the recipe after the sale');
    assert.equal(await stockOf('TEST-PKG-VR-P'), 0, 'the package itself never receives stock');

    const [voidMoves]: any = await connection.query(
      `SELECT product_id, quantity_change, movement_type, notes FROM stock_movements
        WHERE reference_id = ? AND movement_type = 'adjustment' ORDER BY product_id`,
      [sale1],
    );
    assert.deepEqual(voidMoves.map((m: any) => [m.product_id, Number(m.quantity_change)]),
      [['TEST-PKG-VR-A', 2], ['TEST-PKG-VR-B', 24]], 'one adjustment movement per component');
    for (const m of voidMoves) assert.equal(m.notes, voidNote);

    const plainRestored = await restorePackageComponents(connection, {
      originalSaleItemId: plain.itemId, ratio: 1, movementType: 'adjustment',
      referenceId: sale1, note: voidNote,
    });
    assert.equal(plainRestored, false, 'a line with no snapshot rows is not a package line');
    assert.equal(await stockOf('TEST-PKG-VR-C'), 4, 'and nothing was restored for it');

    await assert.rejects(
      () => restorePackageComponents(connection, {
        originalSaleItemId: sold.itemId, ratio: 0, movementType: 'adjustment',
        referenceId: sale1, note: voidNote,
      }),
      /ratio/i,
      'a zero ratio is a caller bug, not a silent no-op',
    );

    // ======================================================================
    // 2. RETURN restores a proportional share and writes negative snapshots
    // ======================================================================
    await insProduct('TEST-PKG-VR-Q', 'VR Fiesta Pack', 'package', 0, null);
    await insUnit('TEST-PKG-VR-U-Q', 'TEST-PKG-VR-Q', 'Piece', 1, 1);
    await insRecipe('TEST-PKG-VR-R4', 'TEST-PKG-VR-Q', 'TEST-PKG-VR-A', 'TEST-PKG-VR-U-A', 1, 1);
    await insRecipe('TEST-PKG-VR-R5', 'TEST-PKG-VR-Q', 'TEST-PKG-VR-B', 'TEST-PKG-VR-U-BCASE', 1, 2);

    const sale2 = 'TEST-PKG-VR-SALE-2';
    await insSale(sale2);
    const sold2 = await processSaleLeg(connection, {
      item: { id: 'TEST-PKG-VR-Q', name: 'VR Fiesta Pack', quantity: 2, price: 999 },
      saleId: sale2, itemIndex: 0, oversellBlock: true,
    });
    assert.equal(await stockOf('TEST-PKG-VR-A'), 8);
    assert.equal(await stockOf('TEST-PKG-VR-B'), 0);
    const [origLine]: any = await connection.query('SELECT cost_at_sale FROM sale_items WHERE id = ?', [sold2.itemId]);
    const [origComps]: any = await connection.query(
      'SELECT cost_at_sale FROM sale_item_package_components WHERE sale_item_id = ? ORDER BY id',
      [sold2.itemId],
    );

    const rtn = await processReturnLeg(connection, {
      saleId: sale2,
      item: { productId: 'TEST-PKG-VR-Q', productName: 'VR Fiesta Pack', quantity: 1, price: 999 },
      posTransId: 'TEST-PKG-VR-RTN-1',
      itemIndex: 0,
    });
    assert.equal(await stockOf('TEST-PKG-VR-A'), 9, 'A +1: half of the 2 the line took');
    assert.equal(await stockOf('TEST-PKG-VR-B'), 12, 'B +12: half of the 24 the line took');
    assert.equal(await stockOf('TEST-PKG-VR-Q'), 0, 'the package itself never receives stock');

    const [rtnLine]: any = await connection.query(
      'SELECT product_id, quantity, cost_at_sale FROM sale_items WHERE id = ?', [rtn.saleItemId],
    );
    assert.equal(rtnLine[0].product_id, 'TEST-PKG-VR-Q', 'the return line is still the package');
    assert.equal(Number(rtnLine[0].quantity), -1);
    assert.ok(near(rtnLine[0].cost_at_sale, Number(origLine[0].cost_at_sale)),
      `the return carries the original per-unit cost ${origLine[0].cost_at_sale}, got ${rtnLine[0].cost_at_sale}`);

    const [neg]: any = await connection.query(
      `SELECT id, component_product_id, component_product_name, selling_unit_id, selling_unit_name,
              selling_unit_factor, quantity_base, cost_at_sale, batch_source
         FROM sale_item_package_components WHERE sale_item_id = ? ORDER BY id`,
      [rtn.saleItemId],
    );
    assert.equal(neg.length, 2, 'one negative snapshot row per original component row');
    assert.equal(neg[0].id, `${rtn.saleItemId}-C1`);
    assert.equal(neg[1].id, `${rtn.saleItemId}-C2`);
    assert.equal(neg[0].component_product_id, 'TEST-PKG-VR-A');
    assert.equal(neg[0].component_product_name, 'VR Spaghetti');
    assert.ok(near(neg[0].quantity_base, -1), `A negative row -1, got ${neg[0].quantity_base}`);
    assert.ok(near(neg[0].cost_at_sale, -Number(origComps[0].cost_at_sale) / 2));
    assert.equal(neg[1].component_product_id, 'TEST-PKG-VR-B');
    assert.equal(neg[1].selling_unit_id, 'TEST-PKG-VR-U-BCASE');
    assert.equal(neg[1].selling_unit_name, 'Case');
    assert.ok(near(neg[1].selling_unit_factor, 12));
    assert.ok(near(neg[1].quantity_base, -12), `B negative row -12, got ${neg[1].quantity_base}`);
    assert.ok(near(neg[1].cost_at_sale, -Number(origComps[1].cost_at_sale) / 2));
    assert.equal(neg[0].batch_source, null);
    assert.equal(neg[1].batch_source, null);

    const [rtnMoves]: any = await connection.query(
      `SELECT product_id, quantity_change FROM stock_movements
        WHERE reference_id = ? AND movement_type = 'return' ORDER BY product_id`,
      ['TEST-PKG-VR-RTN-1'],
    );
    assert.deepEqual(rtnMoves.map((m: any) => [m.product_id, Number(m.quantity_change)]),
      [['TEST-PKG-VR-A', 1], ['TEST-PKG-VR-B', 12]], 'return movements per component, none for the package');

    // Voiding the sale afterwards walks EVERY sale_items row of it, as the void
    // routes do — the return row included. Its negative snapshot rows take back
    // what the return restored, so the void nets to exactly what is still out.
    const [sale2Lines]: any = await connection.query(
      'SELECT id FROM sale_items WHERE sale_id = ? ORDER BY created_at, id', [sale2],
    );
    assert.equal(sale2Lines.length, 2, 'the sale line and the return line');
    for (const l of sale2Lines) {
      assert.equal(await restorePackageComponents(connection, {
        originalSaleItemId: l.id, ratio: 1, movementType: 'adjustment',
        referenceId: sale2, note: `Voiding POS Sale: ${sale2}`,
      }), true);
    }
    assert.equal(await stockOf('TEST-PKG-VR-A'), 10, 'A back to 10 after return + void');
    assert.equal(await stockOf('TEST-PKG-VR-B'), 24, 'B back to 24 after return + void');
    assert.equal(await stockOf('TEST-PKG-VR-Q'), 0);

    // ======================================================================
    // 3. Only whole packages can be returned
    // ======================================================================
    await assert.rejects(
      () => processReturnLeg(connection, {
        saleId: sale2,
        item: { productId: 'TEST-PKG-VR-Q', productName: 'VR Fiesta Pack', quantity: 0.5, price: 999 },
        posTransId: 'TEST-PKG-VR-RTN-2',
        itemIndex: 0,
      }),
      { message: 'Packages can only be returned as whole packages.' },
    );

    // ======================================================================
    // 4. An unknown component cost stays unknown on the negative row
    // ======================================================================
    await insProduct('TEST-PKG-VR-M', 'VR Mystery Item', 'standard', 5, null);
    await insUnit('TEST-PKG-VR-U-M', 'TEST-PKG-VR-M', 'Piece', 1, 1);
    await insProduct('TEST-PKG-VR-R', 'VR Mystery Pack', 'package', 0, null);
    await insUnit('TEST-PKG-VR-U-R', 'TEST-PKG-VR-R', 'Piece', 1, 1);
    await insRecipe('TEST-PKG-VR-R6', 'TEST-PKG-VR-R', 'TEST-PKG-VR-M', 'TEST-PKG-VR-U-M', 1, 1);
    const sale3 = 'TEST-PKG-VR-SALE-3';
    await insSale(sale3);
    await processSaleLeg(connection, {
      item: { id: 'TEST-PKG-VR-R', name: 'VR Mystery Pack', quantity: 2, price: 50 },
      saleId: sale3, itemIndex: 0, oversellBlock: false,
    });
    const rtn3 = await processReturnLeg(connection, {
      saleId: sale3,
      item: { productId: 'TEST-PKG-VR-R', productName: 'VR Mystery Pack', quantity: 1, price: 50 },
      posTransId: 'TEST-PKG-VR-RTN-3',
      itemIndex: 0,
    });
    const [neg3]: any = await connection.query(
      'SELECT quantity_base, cost_at_sale FROM sale_item_package_components WHERE sale_item_id = ?',
      [rtn3.saleItemId],
    );
    assert.equal(neg3.length, 1);
    assert.ok(near(neg3[0].quantity_base, -1));
    assert.equal(neg3[0].cost_at_sale, null, 'NULL stays NULL, never 0');
    assert.equal(await stockOf('TEST-PKG-VR-M'), 4, 'M: 5 - 2 + 1');

    throw new Error('__TEST_ROLLBACK__');
  }).catch((e: any) => {
    if (e.message !== '__TEST_ROLLBACK__') throw e;
  });

  console.log('✓ package-void-return');
})().catch((e) => {
  console.error('Test failed:', e);
  process.exit(1);
});
