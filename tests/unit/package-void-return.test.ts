/**
 * Voiding and returning a package (bundle) line restores the COMPONENT stock the
 * sale actually took, read from sale_item_package_components — never from the
 * current recipe. Only a line that sold WRAPPED package stock (section 5)
 * restores anything onto the package itself: its own snapshot part, at the
 * cost it left, and on a return before any component.
 *
 * Ids use the TEST-PKG-VR- / TEST-PKGRET- prefixes so they cannot collide with
 * the other package tests, which run concurrently in their own transactions.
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

    // ======================================================================
    // 5. A PART-WRAPPED package line: the package's own (wrapped) part goes
    //    back to the package, at the cost it left; a return takes the wrapped
    //    part back first (a returned basket is a finished basket).
    //    Package W = WA ×1 piece + WB ×1 case (12); 3 wrapped in stock @ ₱70.
    // ======================================================================
    await insProduct('TEST-PKGRET-P', 'PKGRET Basket', 'package', 3, null);
    await insUnit('TEST-PKGRET-U-P', 'TEST-PKGRET-P', 'Piece', 1, 1);
    await insBatch('TEST-PKGRET-BATCH-P', 'TEST-PKGRET-P', 3, 70);
    await insProduct('TEST-PKGRET-A', 'PKGRET Spaghetti', 'standard', 10, 40);
    await insUnit('TEST-PKGRET-U-A', 'TEST-PKGRET-A', 'Piece', 1, 1);
    await insBatch('TEST-PKGRET-BATCH-A', 'TEST-PKGRET-A', 10, 40);
    await insProduct('TEST-PKGRET-B', 'PKGRET Sauce', 'standard', 24, 2.5);
    await insUnit('TEST-PKGRET-U-B', 'TEST-PKGRET-B', 'Piece', 1, 1);
    await insUnit('TEST-PKGRET-U-BCASE', 'TEST-PKGRET-B', 'Case', 12, 0);
    await insBatch('TEST-PKGRET-BATCH-B', 'TEST-PKGRET-B', 24, 2.5);
    await insRecipe('TEST-PKGRET-R1', 'TEST-PKGRET-P', 'TEST-PKGRET-A', 'TEST-PKGRET-U-A', 1, 1);
    await insRecipe('TEST-PKGRET-R2', 'TEST-PKGRET-P', 'TEST-PKGRET-B', 'TEST-PKGRET-U-BCASE', 1, 2);

    const PK = 'TEST-PKGRET-P';
    const PA = 'TEST-PKGRET-A';
    const PB = 'TEST-PKGRET-B';
    const sellFive = async (saleId: string) => {
      await insSale(saleId);
      const s = await processSaleLeg(connection, {
        item: { id: PK, name: 'PKGRET Basket', quantity: 5, price: 999 },
        saleId, itemIndex: 0, oversellBlock: true,
      });
      assert.equal(await stockOf(PK), 0, 'the 3 wrapped sell first');
      assert.equal(await stockOf(PA), 8, 'A -2: the 2 counter-assembled');
      assert.equal(await stockOf(PB), 0, 'B -24: 2 cases');
      return s;
    };
    const voidSale = async (saleId: string) => {
      const [lines]: any = await connection.query(
        'SELECT id FROM sale_items WHERE sale_id = ? ORDER BY created_at, id', [saleId],
      );
      for (const l of lines) {
        await restorePackageComponents(connection, {
          originalSaleItemId: l.id, ratio: 1, movementType: 'adjustment',
          referenceId: saleId, note: `Voiding POS Sale: ${saleId}`,
        });
      }
    };
    const returnQty = (saleId: string, qty: number, posTransId: string) =>
      processReturnLeg(connection, {
        saleId,
        item: { productId: PK, productName: 'PKGRET Basket', quantity: qty, price: 999 },
        posTransId,
        itemIndex: 0,
      });
    const movesFor = async (ref: string) => {
      const [rows]: any = await connection.query(
        `SELECT product_id, quantity_change, movement_type FROM stock_movements
          WHERE reference_id = ? ORDER BY product_id`,
        [ref],
      );
      return rows.map((m: any) => [m.product_id, Number(m.quantity_change), m.movement_type]);
    };

    // --- 5a. VOID: every part goes back, the own part at its original cost --
    const sale5 = 'TEST-PKGRET-SALE-1';
    const sold5 = await sellFive(sale5);
    const [own5]: any = await connection.query(
      `SELECT component_product_id, quantity_base, cost_at_sale FROM sale_item_package_components
        WHERE sale_item_id = ? AND component_product_id = ?`,
      [sold5.itemId, PK],
    );
    assert.equal(own5.length, 1, 'the sale snapshotted its own part');
    assert.ok(near(own5[0].quantity_base, 3) && near(own5[0].cost_at_sale, 210), 'own part 3 @ 70 = 210');

    await voidSale(sale5);
    assert.equal(await stockOf(PK), 3, 'void: P +3 back to wrapped stock');
    assert.equal(await stockOf(PA), 10, 'void: A +2');
    assert.equal(await stockOf(PB), 24, 'void: B +24');
    const voidMoves5 = (await movesFor(sale5)).filter((m: any) => m[2] === 'adjustment');
    assert.deepEqual(voidMoves5, [[PA, 2, 'adjustment'], [PK, 3, 'adjustment'], [PB, 24, 'adjustment']]
      .sort((a: any, b: any) => String(a[0]).localeCompare(String(b[0]))),
      'void movements: one adjustment per part, the package included');
    const [voidBatch]: any = await connection.query(
      `SELECT quantity_in, quantity_remaining, unit_cost FROM inventory_batches
        WHERE product_id = ? AND source_type = 'adjustment'`,
      [PK],
    );
    assert.equal(voidBatch.length, 1, 'the restored wrapped part is a real batch');
    assert.ok(near(voidBatch[0].quantity_in, 3));
    assert.ok(near(voidBatch[0].unit_cost, 70), `restored at the cost it left (70), not 0: got ${voidBatch[0].unit_cost}`);

    // --- 5b. RETURN 1, then 4 more: the own part first, then components ----
    const sale6 = 'TEST-PKGRET-SALE-2';
    await sellFive(sale6);
    const rtn6a = await returnQty(sale6, 1, 'TEST-PKGRET-RTN-1');
    assert.equal(await stockOf(PK), 1, 'return 1: the wrapped part goes back first');
    assert.equal(await stockOf(PA), 8, 'return 1: A untouched');
    assert.equal(await stockOf(PB), 0, 'return 1: B untouched');
    assert.deepEqual(await movesFor('TEST-PKGRET-RTN-1'), [[PK, 1, 'return']],
      'return 1: one return movement, on the package');
    const [rtnBatch]: any = await connection.query(
      `SELECT quantity_in, unit_cost FROM inventory_batches WHERE product_id = ? AND source_type = 'return'`,
      [PK],
    );
    assert.equal(rtnBatch.length, 1);
    assert.ok(near(rtnBatch[0].quantity_in, 1));
    assert.ok(near(rtnBatch[0].unit_cost, 70), `returned basket re-enters at 70, got ${rtnBatch[0].unit_cost}`);
    const [neg6a]: any = await connection.query(
      `SELECT component_product_id, quantity_base, cost_at_sale FROM sale_item_package_components
        WHERE sale_item_id = ? ORDER BY CHAR_LENGTH(id), id`,
      [rtn6a.saleItemId],
    );
    assert.equal(neg6a.length, 1, 'only what was restored is recorded');
    assert.equal(neg6a[0].component_product_id, PK);
    assert.ok(near(neg6a[0].quantity_base, -1), `own row -1, got ${neg6a[0].quantity_base}`);
    assert.ok(near(neg6a[0].cost_at_sale, -70), `own row cost -70, got ${neg6a[0].cost_at_sale}`);

    const rtn6b = await returnQty(sale6, 4, 'TEST-PKGRET-RTN-2');
    assert.equal(await stockOf(PK), 3, 'return 4 more: P +2 (own total 3)');
    assert.equal(await stockOf(PA), 10, 'return 4 more: A +2');
    assert.equal(await stockOf(PB), 24, 'return 4 more: B +24');
    const [neg6b]: any = await connection.query(
      `SELECT component_product_id, quantity_base, cost_at_sale FROM sale_item_package_components
        WHERE sale_item_id = ? ORDER BY component_product_id`,
      [rtn6b.saleItemId],
    );
    assert.deepEqual(neg6b.map((r: any) => [r.component_product_id, Number(r.quantity_base), Number(r.cost_at_sale)]),
      [[PA, -2, -80], [PK, -2, -140], [PB, -24, -60]]
        .sort((a: any, b: any) => String(a[0]).localeCompare(String(b[0]))),
      'return 4: own -2 @ -140, A -2 @ -80, B -24 @ -60');

    // Voiding the fully returned sale gives back nothing more.
    await voidSale(sale6);
    assert.equal(await stockOf(PK), 3, 'void after a full return: P unchanged');
    assert.equal(await stockOf(PA), 10, 'void after a full return: A unchanged');
    assert.equal(await stockOf(PB), 24, 'void after a full return: B unchanged');

    // --- 5c. RETURN 1 then VOID: only what is still out comes back -----------
    const sale7 = 'TEST-PKGRET-SALE-3';
    await sellFive(sale7);
    await returnQty(sale7, 1, 'TEST-PKGRET-RTN-3');
    assert.equal(await stockOf(PK), 1);
    await voidSale(sale7);
    assert.equal(await stockOf(PK), 3, 'void after return 1: P +2');
    assert.equal(await stockOf(PA), 10, 'void after return 1: A +2');
    assert.equal(await stockOf(PB), 24, 'void after return 1: B +24');
    const [pkBatches]: any = await connection.query(
      'SELECT COALESCE(SUM(quantity_remaining), 0) AS q FROM inventory_batches WHERE product_id = ?', [PK],
    );
    assert.ok(near(pkBatches[0].q, 3), `package batches agree with its stock (3), got ${pkBatches[0].q}`);

    throw new Error('__TEST_ROLLBACK__');
  }).catch((e: any) => {
    if (e.message !== '__TEST_ROLLBACK__') throw e;
  });

  console.log('✓ package-void-return');
})().catch((e) => {
  console.error('Test failed:', e);
  process.exit(1);
});
