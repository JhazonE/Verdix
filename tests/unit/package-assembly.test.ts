/**
 * Assembling packages from their components, and disassembling them back
 * (lib/package-assembly.ts).
 *
 * Everything except the concurrency case runs inside ONE transaction that is
 * rolled back at the end. The concurrency case needs two connections to see
 * each other's committed rows, so it seeds a tiny set of uniquely-keyed rows,
 * and removes them by EXACT id in its finally block.
 *
 * Ids use the TEST-PKGASM- prefix so nothing collides with the other package
 * tests that run concurrently against the same database.
 */
import assert from 'node:assert/strict';
import { getConnection, withTransaction } from '../../lib/mysql';
import { assemblePackage, disassemblePackage, getAssemblyHistory } from '../../lib/package-assembly';
import { updateStockAndRecordMovement } from '../../lib/stock-movements';

const near = (a: unknown, b: number) => Math.abs(Number(a) - b) < 1e-6;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function seeders(connection: any) {
  const insProduct = (
    id: string, name: string, type: string, stock: number, cost: number | null,
    availability: string | null = null,
  ) =>
    connection.query(
      `INSERT INTO products (id, name, sku, stock, cost, price, type, unit_of_measure, availability, earns_points, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 10, ?, 'Piece', ?, 1, NOW(), NOW())`,
      [id, name, `SKU-${id}`, stock, cost, type, availability],
    );
  const insUnit = (id: string, productId: string, name: string, factor: number, isBase: number) =>
    connection.query(
      `INSERT INTO product_selling_units (id, product_id, name, factor, cost, price, is_base, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, 1, ?, NOW(), NOW())`,
      [id, productId, name, factor, isBase],
    );
  const insBatch = (id: string, productId: string, qty: number, unitCost: number, source = 'purchase') =>
    connection.query(
      `INSERT INTO inventory_batches (id, product_id, received_date, quantity_in, quantity_remaining, unit_cost, selling_price, source_type, created_at, updated_at)
       VALUES (?, ?, DATE_SUB(CURDATE(), INTERVAL 30 DAY), ?, ?, ?, 1, ?, NOW(), NOW())`,
      [id, productId, qty, qty, unitCost, source],
    );
  const insRecipe = (id: string, pkgId: string, compId: string, unitId: string, qty: number, sort: number) =>
    connection.query(
      `INSERT INTO product_package_components (id, package_product_id, component_product_id, component_selling_unit_id, quantity, sort_order)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, pkgId, compId, unitId, qty, sort],
    );
  return { insProduct, insUnit, insBatch, insRecipe };
}

(async () => {
  await withTransaction(async (connection) => {
    const { insProduct, insUnit, insBatch, insRecipe } = seeders(connection);
    const stockOf = async (id: string) => {
      const [rows]: any = await connection.query('SELECT stock FROM products WHERE id = ?', [id]);
      return Number(rows[0].stock);
    };
    const count = async (sql: string, params: any[]) => {
      const [rows]: any = await connection.query(sql, params);
      return Number(rows[0].n);
    };
    /** Everything assembly could write for these products, as one comparable string. */
    const footprint = async (ids: string[]) => {
      const [p]: any = await connection.query('SELECT id, stock FROM products WHERE id IN (?) ORDER BY id', [ids]);
      const [b]: any = await connection.query(
        'SELECT id, quantity_remaining FROM inventory_batches WHERE product_id IN (?) ORDER BY id', [ids]);
      const moves = await count('SELECT COUNT(*) AS n FROM stock_movements WHERE product_id IN (?)', [ids]);
      const logs = await count('SELECT COUNT(*) AS n FROM package_assembly_logs WHERE package_product_id IN (?)', [ids]);
      return JSON.stringify({
        p: p.map((r: any) => [r.id, Number(r.stock)]),
        b: b.map((r: any) => [r.id, Number(r.quantity_remaining)]),
        moves, logs,
      });
    };

    // --- seed: package P = A ×1 piece + B ×1 case (of 12) ---------------
    const P = 'TEST-PKGASM-P', A = 'TEST-PKGASM-A', B = 'TEST-PKGASM-B', C = 'TEST-PKGASM-C';
    await insProduct(P, 'Asm Noche Buena', 'package', 0, null);
    await insUnit('TEST-PKGASM-U-P', P, 'Piece', 1, 1);
    await insProduct(A, 'Asm Spaghetti', 'standard', 10, 40);
    await insUnit('TEST-PKGASM-U-A', A, 'Piece', 1, 1);
    await insBatch('TEST-PKGASM-BATCH-A', A, 10, 40);
    await insProduct(B, 'Asm Sauce Sachet', 'standard', 48, 2.5);
    await insUnit('TEST-PKGASM-U-B', B, 'Piece', 1, 1);
    await insUnit('TEST-PKGASM-U-BCASE', B, 'Case', 12, 0);
    await insBatch('TEST-PKGASM-BATCH-B', B, 48, 2.5);
    await insProduct(C, 'Asm Cheese', 'standard', 10, 9);
    await insUnit('TEST-PKGASM-U-C', C, 'Piece', 1, 1);
    await insBatch('TEST-PKGASM-BATCH-C', C, 10, 9);
    await insRecipe('TEST-PKGASM-R1', P, A, 'TEST-PKGASM-U-A', 1, 1);
    await insRecipe('TEST-PKGASM-R2', P, B, 'TEST-PKGASM-U-BCASE', 1, 2);
    const ids = [P, A, B, C];

    // --- quantity must be a whole positive number --------------------------
    for (const bad of [0, 1.5, -1, NaN]) {
      const before = await footprint(ids);
      await assert.rejects(
        () => assemblePackage(connection, { packageId: P, quantity: bad, userId: 'u1' }),
        /whole number/i,
        `assemble ${bad} is refused`,
      );
      await assert.rejects(
        () => disassemblePackage(connection, { packageId: P, quantity: bad, userId: 'u1' }),
        /whole number/i,
        `disassemble ${bad} is refused`,
      );
      assert.equal(await footprint(ids), before, `nothing written for quantity ${bad}`);
    }

    // --- not a package -------------------------------------------------------
    await assert.rejects(
      () => assemblePackage(connection, { packageId: A, quantity: 1, userId: 'u1' }),
      /not a package/i,
    );

    // --- short component: refused, names it, nothing written --------------
    {
      const before = await footprint(ids);
      await assert.rejects(
        () => assemblePackage(connection, { packageId: P, quantity: 5, userId: 'u1' }),
        (e: any) => {
          assert.ok(String(e.message).includes('Asm Sauce Sachet'), `names the short component: ${e.message}`);
          return true;
        },
      );
      assert.equal(await footprint(ids), before, 'a short component writes nothing');
    }

    // --- assemble 2 ----------------------------------------------------------
    const r = await assemblePackage(connection, { packageId: P, quantity: 2, userId: 'u1', notes: 'Rush' });
    assert.equal(r.quantity, 2);
    assert.ok(near(r.unitCost, 70), `unit cost 40 + 12×2.5 = 70, got ${r.unitCost}`);
    assert.equal(await stockOf(A), 8, 'A: 10 − 2');
    assert.equal(await stockOf(B), 24, 'B: 48 − 2×12');
    assert.equal(await stockOf(P), 2, 'P: +2 wrapped');

    const [moves]: any = await connection.query(
      `SELECT product_id, quantity_change, movement_type, notes FROM stock_movements
        WHERE reference_id = ? ORDER BY product_id`,
      [r.logId],
    );
    assert.deepEqual(moves.map((m: any) => [m.product_id, Number(m.quantity_change), m.movement_type]), [
      [A, -2, 'adjustment'], [B, -24, 'adjustment'], [P, 2, 'adjustment'],
    ], 'one adjustment movement per component and one for P');
    assert.ok(String(moves[0].notes).includes('Asm Noche Buena'), `component note names the package: ${moves[0].notes}`);

    const [pBatches]: any = await connection.query(
      'SELECT id, quantity_in, quantity_remaining, unit_cost, source_type FROM inventory_batches WHERE product_id = ?',
      [P],
    );
    assert.equal(pBatches.length, 1, 'P gets ONE new batch');
    assert.ok(near(pBatches[0].quantity_in, 2) && near(pBatches[0].quantity_remaining, 2));
    assert.ok(near(pBatches[0].unit_cost, 70), `batch unit_cost 70, got ${pBatches[0].unit_cost}`);
    assert.equal(pBatches[0].source_type, 'adjustment');

    // Component batches were consumed FIFO, once (no double deduction).
    const [aB]: any = await connection.query('SELECT quantity_remaining FROM inventory_batches WHERE id = ?', ['TEST-PKGASM-BATCH-A']);
    assert.ok(near(aB[0].quantity_remaining, 8), `A batch 10 − 2, got ${aB[0].quantity_remaining}`);
    const [bB]: any = await connection.query('SELECT quantity_remaining FROM inventory_batches WHERE id = ?', ['TEST-PKGASM-BATCH-B']);
    assert.ok(near(bB[0].quantity_remaining, 24), `B batch 48 − 24, got ${bB[0].quantity_remaining}`);
    assert.equal(await count('SELECT COUNT(*) AS n FROM inventory_batches WHERE product_id IN (?)', [[A, B]]), 2,
      'no extra batches for components on assembly');

    const [logs]: any = await connection.query('SELECT * FROM package_assembly_logs WHERE id = ?', [r.logId]);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].direction, 'assemble');
    assert.equal(logs[0].package_product_id, P);
    assert.ok(near(logs[0].quantity, 2));
    assert.ok(near(logs[0].unit_cost, 70));
    assert.equal(logs[0].batch_id, pBatches[0].id, 'log points at the batch it created');
    assert.equal(logs[0].created_by, 'u1');
    assert.equal(logs[0].notes, 'Rush');
    const [lc]: any = await connection.query(
      'SELECT component_product_id, component_name, quantity_base, cost FROM package_assembly_log_components WHERE log_id = ? ORDER BY component_product_id',
      [r.logId],
    );
    assert.deepEqual(lc.map((x: any) => [x.component_product_id, x.component_name, Number(x.quantity_base), Number(x.cost)]), [
      [A, 'Asm Spaghetti', 2, 80], [B, 'Asm Sauce Sachet', 24, 60],
    ]);

    // History reads it back, newest first, with its components.
    const hist = await getAssemblyHistory(P, 10, connection);
    assert.equal(hist.length, 1);
    assert.equal(hist[0].id, r.logId);
    assert.equal(hist[0].direction, 'assemble');
    assert.equal(hist[0].quantity, 2);
    assert.ok(near(hist[0].unitCost, 70));
    assert.equal(hist[0].components.length, 2);

    // --- recipe edited after assembly (A removed, C added); costs moved -----
    // Disassembly must unwind what was ASSEMBLED (A and B at 40 and 2.5), never
    // the current recipe or the current products.cost.
    await connection.query('DELETE FROM product_package_components WHERE id = ?', ['TEST-PKGASM-R1']);
    await insRecipe('TEST-PKGASM-R3', P, C, 'TEST-PKGASM-U-C', 1, 3);
    await connection.query('UPDATE products SET cost = 45 WHERE id = ?', [A]);
    await connection.query('UPDATE products SET cost = 3 WHERE id = ?', [B]);

    const d = await disassemblePackage(connection, { packageId: P, quantity: 1, userId: 'u2' });
    assert.equal(d.quantity, 1);
    assert.equal(await stockOf(P), 1, 'P: 2 − 1');
    assert.equal(await stockOf(A), 9, 'A: 8 + 1');
    assert.equal(await stockOf(B), 36, 'B: 24 + 12');
    assert.equal(await stockOf(C), 10, 'C is never returned: it was not in the assembled package');
    const [pAfter]: any = await connection.query('SELECT quantity_remaining FROM inventory_batches WHERE id = ?', [pBatches[0].id]);
    assert.ok(near(pAfter[0].quantity_remaining, 1), 'FIFO took 1 from the package batch');
    const [newA]: any = await connection.query(
      `SELECT quantity_in, unit_cost FROM inventory_batches WHERE product_id = ? AND id <> 'TEST-PKGASM-BATCH-A'`, [A]);
    assert.equal(newA.length, 1, 'one returned batch for A');
    assert.ok(near(newA[0].quantity_in, 1) && near(newA[0].unit_cost, 40), `A back at 40, got ${newA[0].unit_cost}`);
    const [newB]: any = await connection.query(
      `SELECT quantity_in, unit_cost FROM inventory_batches WHERE product_id = ? AND id <> 'TEST-PKGASM-BATCH-B'`, [B]);
    assert.equal(newB.length, 1, 'one returned batch for B');
    assert.ok(near(newB[0].quantity_in, 12) && near(newB[0].unit_cost, 2.5), `B back at 2.5, got ${newB[0].unit_cost}`);
    assert.equal(await count('SELECT COUNT(*) AS n FROM inventory_batches WHERE product_id = ?', [C]), 1, 'no batch for C');

    const [dMoves]: any = await connection.query(
      'SELECT product_id, quantity_change FROM stock_movements WHERE reference_id = ? ORDER BY product_id', [d.logId]);
    assert.deepEqual(dMoves.map((m: any) => [m.product_id, Number(m.quantity_change)]), [[A, 1], [B, 12], [P, -1]]);
    const [dLog]: any = await connection.query('SELECT * FROM package_assembly_logs WHERE id = ?', [d.logId]);
    assert.equal(dLog[0].direction, 'disassemble');
    assert.ok(near(dLog[0].quantity, 1));
    assert.ok(near(dLog[0].unit_cost, 70), 'disassembly unit cost = what came off the package batch');
    assert.equal(dLog[0].batch_id, pBatches[0].id);
    const [dLc]: any = await connection.query(
      'SELECT component_product_id, quantity_base, cost FROM package_assembly_log_components WHERE log_id = ? ORDER BY component_product_id',
      [d.logId],
    );
    assert.deepEqual(dLc.map((x: any) => [x.component_product_id, Number(x.quantity_base), Number(x.cost)]), [
      [A, 1, 40], [B, 12, 30],
    ]);

    // --- disassemble more than wrapped stock: refused, nothing written ------
    {
      const before = await footprint(ids);
      await assert.rejects(
        () => disassemblePackage(connection, { packageId: P, quantity: 2, userId: 'u1' }),
        /wrapped|only 1/i,
      );
      assert.equal(await footprint(ids), before, 'over-disassembly writes nothing');
    }

    // --- Unavailable component and empty recipe are refused ------------------
    const Q = 'TEST-PKGASM-Q', X = 'TEST-PKGASM-X';
    await insProduct(Q, 'Asm Blocked Pack', 'package', 0, null);
    await insUnit('TEST-PKGASM-U-Q', Q, 'Piece', 1, 1);
    await insProduct(X, 'Asm Switched Off', 'standard', 10, 1, 'Unavailable');
    await insUnit('TEST-PKGASM-U-X', X, 'Piece', 1, 1);
    await insBatch('TEST-PKGASM-BATCH-X', X, 10, 1);
    await insRecipe('TEST-PKGASM-R4', Q, X, 'TEST-PKGASM-U-X', 1, 1);
    {
      const before = await footprint([Q, X]);
      await assert.rejects(
        () => assemblePackage(connection, { packageId: Q, quantity: 1, userId: 'u1' }),
        /Asm Switched Off/,
      );
      assert.equal(await footprint([Q, X]), before);
    }
    const E = 'TEST-PKGASM-EMPTY';
    await insProduct(E, 'Asm Empty Basket', 'package', 0, null);
    await insUnit('TEST-PKGASM-U-E', E, 'Piece', 1, 1);
    await assert.rejects(
      () => assemblePackage(connection, { packageId: E, quantity: 1, userId: 'u1' }),
      /no contents|no components/i,
    );

    // --- batch records short of products.stock: still assembles -----------
    // products.stock is the refusal; the 2 units of M2 its one-unit batch does
    // not cover are costed at products.cost (4), like a sale's fallback.
    const M = 'TEST-PKGASM-M', M1 = 'TEST-PKGASM-M1', M2 = 'TEST-PKGASM-M2';
    await insProduct(M, 'Asm Midway Pack', 'package', 0, null);
    await insUnit('TEST-PKGASM-U-M', M, 'Piece', 1, 1);
    await insProduct(M1, 'Asm Midway One', 'standard', 5, 1);
    await insUnit('TEST-PKGASM-U-M1', M1, 'Piece', 1, 1);
    await insBatch('TEST-PKGASM-BATCH-M1', M1, 5, 1);
    await insProduct(M2, 'Asm Midway Two', 'standard', 5, 4);
    await insUnit('TEST-PKGASM-U-M2', M2, 'Piece', 1, 1);
    await insBatch('TEST-PKGASM-BATCH-M2', M2, 1, 1);
    await insRecipe('TEST-PKGASM-R5', M, M1, 'TEST-PKGASM-U-M1', 1, 1);
    await insRecipe('TEST-PKGASM-R6', M, M2, 'TEST-PKGASM-U-M2', 1, 2);
    {
      // --- a write failing mid-way is rolled back to nothing (savepoint) ---
      // The stock write for M2 (the SECOND component, after M1 already moved)
      // is made to fail through a connection wrapper.
      const before = await footprint([M, M1, M2]);
      const failing: any = Object.create(connection);
      failing.query = (...args: any[]) => {
        const sql = String(args[0]);
        if (/^UPDATE products SET stock/.test(sql.trim()) && Array.isArray(args[1]) && args[1][1] === M2) {
          return Promise.reject(new Error('injected mid-way failure'));
        }
        return (connection.query as any)(...args);
      };
      await assert.rejects(
        () => assemblePackage(failing, { packageId: M, quantity: 3, userId: 'u1' }),
        /injected mid-way failure/,
      );
      assert.equal(await footprint([M, M1, M2]), before, 'a mid-way failure leaves nothing behind');
    }
    {
      const rm = await assemblePackage(connection, { packageId: M, quantity: 3, userId: 'u1' });
      assert.equal(await stockOf(M1), 2);
      assert.equal(await stockOf(M2), 2);
      assert.equal(await stockOf(M), 3);
      // M1: 3 × 1 = 3. M2: 1 × 1 (batch) + 2 × 4 (products.cost fallback) = 9.
      assert.ok(near(rm.unitCost, 4), `(3 + 9) / 3 = 4, got ${rm.unitCost}`);
      const [mLc]: any = await connection.query(
        'SELECT component_product_id, cost FROM package_assembly_log_components WHERE log_id = ? ORDER BY component_product_id',
        [rm.logId]);
      assert.deepEqual(mLc.map((x: any) => [x.component_product_id, Number(x.cost)]), [[M1, 3], [M2, 9]]);
    }

    // --- a component with stock but NO batch rows at all --------------------
    const NB = 'TEST-PKGASM-NB', NB1 = 'TEST-PKGASM-NB1';
    await insProduct(NB, 'Asm No Batch Pack', 'package', 0, null);
    await insUnit('TEST-PKGASM-U-NB', NB, 'Piece', 1, 1);
    await insProduct(NB1, 'Asm No Batch Part', 'standard', 6, 2.75);
    await insUnit('TEST-PKGASM-U-NB1', NB1, 'Piece', 1, 1);
    await insRecipe('TEST-PKGASM-R10', NB, NB1, 'TEST-PKGASM-U-NB1', 2, 1);
    {
      const rnb = await assemblePackage(connection, { packageId: NB, quantity: 3, userId: 'u1' });
      assert.equal(await stockOf(NB1), 0, 'all 6 drawn');
      assert.equal(await stockOf(NB), 3);
      assert.ok(near(rnb.unitCost, 5.5), `2 × 2.75 from products.cost, got ${rnb.unitCost}`);
      const [nbB]: any = await connection.query('SELECT unit_cost FROM inventory_batches WHERE product_id = ?', [NB]);
      assert.equal(nbB.length, 1);
      assert.ok(near(nbB[0].unit_cost, 5.5));
      // Still refused when products.stock itself is short.
      await assert.rejects(
        () => assemblePackage(connection, { packageId: NB, quantity: 1, userId: 'u1' }),
        /Asm No Batch Part/,
      );
    }

    // --- exact scaling: disassemble 1 of a 49-unit assembly -----------------
    // 49 × (1/49) is 0.9999999999999999 in floating point; the returned
    // quantities must be exactly the recipe's.
    const F = 'TEST-PKGASM-F', F1 = 'TEST-PKGASM-F1', F2 = 'TEST-PKGASM-F2';
    await insProduct(F, 'Asm Fortynine Pack', 'package', 0, null);
    await insUnit('TEST-PKGASM-U-F', F, 'Piece', 1, 1);
    await insProduct(F1, 'Asm Fortynine One', 'standard', 49, 1);
    await insUnit('TEST-PKGASM-U-F1', F1, 'Piece', 1, 1);
    await insBatch('TEST-PKGASM-BATCH-F1', F1, 49, 1);
    await insProduct(F2, 'Asm Fortynine Three', 'standard', 147, 1);
    await insUnit('TEST-PKGASM-U-F2', F2, 'Piece', 1, 1);
    await insBatch('TEST-PKGASM-BATCH-F2', F2, 147, 1);
    await insRecipe('TEST-PKGASM-R11', F, F1, 'TEST-PKGASM-U-F1', 1, 1);
    await insRecipe('TEST-PKGASM-R12', F, F2, 'TEST-PKGASM-U-F2', 3, 2);
    {
      await assemblePackage(connection, { packageId: F, quantity: 49, userId: 'u1' });
      // DECIMAL(15,4) columns would round 0.9999999999999999 back to 1, hiding
      // the error, so capture the raw numbers sent for the movement rows.
      const sentChanges: Array<[string, number]> = [];
      const capturing: any = Object.create(connection);
      capturing.query = (...args: any[]) => {
        if (/INSERT INTO stock_movements/.test(String(args[0]))) {
          sentChanges.push([args[1][1], args[1][4]]);
        }
        return (connection.query as any)(...args);
      };
      const df = await disassemblePackage(capturing, { packageId: F, quantity: 1, userId: 'u1' });
      sentChanges.sort((a, b) => a[0].localeCompare(b[0]));
      assert.deepEqual(sentChanges, [[F, -1], [F1, 1], [F2, 3]],
        `exact JS quantities, not 0.9999999999999999: ${JSON.stringify(sentChanges)}`);
      const [fMoves]: any = await connection.query(
        'SELECT product_id, quantity_change FROM stock_movements WHERE reference_id = ? ORDER BY product_id', [df.logId]);
      assert.deepEqual(fMoves.map((m: any) => [m.product_id, Number(m.quantity_change)]), [[F, -1], [F1, 1], [F2, 3]],
        'exactly the recipe quantities come back');
      assert.equal(await stockOf(F1), 1);
      assert.equal(await stockOf(F2), 3);
      const [fB]: any = await connection.query(
        `SELECT product_id, quantity_in FROM inventory_batches
          WHERE product_id IN (?) AND id NOT IN ('TEST-PKGASM-BATCH-F1','TEST-PKGASM-BATCH-F2') ORDER BY product_id`,
        [[F1, F2]]);
      assert.deepEqual(fB.map((b: any) => [b.product_id, Number(b.quantity_in)]), [[F1, 1], [F2, 3]]);
    }

    // --- unknown component cost ---------------------------------------------
    const U = 'TEST-PKGASM-UNK', U1 = 'TEST-PKGASM-UNK1', U2 = 'TEST-PKGASM-UNK2';
    await insProduct(U, 'Asm Unknown Pack', 'package', 0, null);
    await insUnit('TEST-PKGASM-U-UNK', U, 'Piece', 1, 1);
    await insProduct(U1, 'Asm Mystery', 'standard', 5, null);
    await insUnit('TEST-PKGASM-U-UNK1', U1, 'Piece', 1, 1);
    await insBatch('TEST-PKGASM-BATCH-UNK1', U1, 5, 0, 'adjustment'); // uncosted
    await insProduct(U2, 'Asm Known', 'standard', 5, 3);
    await insUnit('TEST-PKGASM-U-UNK2', U2, 'Piece', 1, 1);
    await insBatch('TEST-PKGASM-BATCH-UNK2', U2, 5, 3);
    await insRecipe('TEST-PKGASM-R7', U, U1, 'TEST-PKGASM-U-UNK1', 1, 1);
    await insRecipe('TEST-PKGASM-R8', U, U2, 'TEST-PKGASM-U-UNK2', 1, 2);
    const ru = await assemblePackage(connection, { packageId: U, quantity: 2, userId: 'u1' });
    assert.equal(ru.unitCost, null, 'one unknown component makes the package cost unknown');
    const [uB]: any = await connection.query('SELECT unit_cost, source_type FROM inventory_batches WHERE product_id = ?', [U]);
    assert.equal(uB.length, 1);
    assert.ok(near(uB[0].unit_cost, 0), 'unknown cost is a 0 batch...');
    assert.equal(uB[0].source_type, 'adjustment', '...of source adjustment, which FIFO reads as unknown');
    const [uLog]: any = await connection.query('SELECT unit_cost FROM package_assembly_logs WHERE id = ?', [ru.logId]);
    assert.equal(uLog[0].unit_cost, null, 'log unit_cost NULL, never 0');
    const [uLc]: any = await connection.query(
      'SELECT component_product_id, cost FROM package_assembly_log_components WHERE log_id = ? ORDER BY component_product_id', [ru.logId]);
    assert.equal(uLc[0].cost, null, 'the unknown component row is NULL');
    assert.ok(near(uLc[1].cost, 6), 'the known component keeps its own line cost');

    // Disassembling it returns U1 with NO cost override (products.cost NULL -> 0 batch).
    const du = await disassemblePackage(connection, { packageId: U, quantity: 1, userId: 'u1' });
    const [duLog]: any = await connection.query('SELECT unit_cost FROM package_assembly_logs WHERE id = ?', [du.logId]);
    assert.equal(duLog[0].unit_cost, null);
    assert.equal(await stockOf(U1), 4);
    assert.equal(await stockOf(U2), 4);

    // --- package stock with no assembly log (a plain adjustment +3) ----------
    // Components come back from the CURRENT recipe at the current products.cost.
    const N = 'TEST-PKGASM-N', N1 = 'TEST-PKGASM-N1';
    await insProduct(N, 'Asm Adjusted Pack', 'package', 0, null);
    await insUnit('TEST-PKGASM-U-N', N, 'Piece', 1, 1);
    await insProduct(N1, 'Asm Adjusted Part', 'standard', 0, 7);
    await insUnit('TEST-PKGASM-U-N1', N1, 'Piece', 1, 1);
    await insUnit('TEST-PKGASM-U-N1PK', N1, 'Pack', 2, 0);
    await insRecipe('TEST-PKGASM-R9', N, N1, 'TEST-PKGASM-U-N1PK', 1, 1);
    await updateStockAndRecordMovement(N, 3, 'adjustment', 'TEST-PKGASM-ADJ', 'adjustment', 'found', connection);
    assert.equal(await stockOf(N), 3);
    const dn = await disassemblePackage(connection, { packageId: N, quantity: 1, userId: 'u1' });
    assert.equal(await stockOf(N), 2);
    assert.equal(await stockOf(N1), 2, 'one pack of 2 comes back');
    const [n1B]: any = await connection.query('SELECT quantity_in, unit_cost FROM inventory_batches WHERE product_id = ?', [N1]);
    assert.equal(n1B.length, 1);
    assert.ok(near(n1B[0].quantity_in, 2) && near(n1B[0].unit_cost, 7), `at products.cost 7, got ${n1B[0].unit_cost}`);
    const [dnLc]: any = await connection.query(
      'SELECT component_product_id, quantity_base, cost FROM package_assembly_log_components WHERE log_id = ?', [dn.logId]);
    assert.deepEqual(dnLc.map((x: any) => [x.component_product_id, Number(x.quantity_base), Number(x.cost)]), [[N1, 2, 14]]);

    throw new Error('__TEST_ROLLBACK__');
  }).catch((e: any) => {
    if (e.message !== '__TEST_ROLLBACK__') throw e;
  });

  // --- concurrency: assembly vs. a sale of one of its components ----------
  // Committed rows (two connections must see each other's commits). The other
  // connection takes A first, then B — id order, the same order assembly locks
  // in — so the assembly must WAIT for it, then proceed; no deadlock.
  const stamp = `${Date.now()}`;
  const CP = `TEST-PKGASM-CC-P-${stamp}`, CA = `TEST-PKGASM-CC-A-${stamp}`, CB = `TEST-PKGASM-CC-B-${stamp}`;
  const productIds = [CA, CB, CP];
  const unitIds = [`TEST-PKGASM-CC-UA-${stamp}`, `TEST-PKGASM-CC-UB-${stamp}`, `TEST-PKGASM-CC-UP-${stamp}`];
  const recipeIds = [`TEST-PKGASM-CC-R1-${stamp}`, `TEST-PKGASM-CC-R2-${stamp}`];
  const batchIds = [`TEST-PKGASM-CC-BA-${stamp}`, `TEST-PKGASM-CC-BB-${stamp}`];
  let logId: string | null = null;
  const seedConn = await getConnection();
  const conn1 = await getConnection();
  const conn2 = await getConnection();
  try {
    const s = seeders(seedConn);
    await s.insProduct(CP, 'Asm CC Pack', 'package', 0, null);
    await s.insUnit(unitIds[2], CP, 'Piece', 1, 1);
    await s.insProduct(CA, 'Asm CC A', 'standard', 10, 5);
    await s.insUnit(unitIds[0], CA, 'Piece', 1, 1);
    await s.insBatch(batchIds[0], CA, 10, 5);
    await s.insProduct(CB, 'Asm CC B', 'standard', 10, 1);
    await s.insUnit(unitIds[1], CB, 'Piece', 1, 1);
    await s.insBatch(batchIds[1], CB, 10, 1);
    await s.insRecipe(recipeIds[0], CP, CA, unitIds[0], 1, 1);
    await s.insRecipe(recipeIds[1], CP, CB, unitIds[1], 2, 2);

    for (const c of [conn1, conn2]) await c.query('SET SESSION innodb_lock_wait_timeout = 10');
    await conn2.beginTransaction();
    await conn1.beginTransaction();

    // conn2 sells one A: holds A's row lock, uncommitted.
    await updateStockAndRecordMovement(CA, -1, 'sale', `TEST-PKGASM-CC-S-${stamp}`, 'sale', 'cc sale', conn2);
    // conn1 assembles: blocks on A in its up-front lock.
    let assembled = false;
    const p1 = assemblePackage(conn1, { packageId: CP, quantity: 1, userId: 'u1' }).then((res) => {
      assembled = true;
      return res;
    });
    await sleep(400);
    assert.equal(assembled, false, 'assembly waits for the lock on A');
    // conn2 continues in id order (B) and commits.
    await updateStockAndRecordMovement(CB, -1, 'sale', `TEST-PKGASM-CC-S-${stamp}`, 'sale', 'cc sale', conn2);
    await conn2.commit();
    const res = await p1;
    logId = res.logId;
    await conn1.commit();

    const [rows]: any = await seedConn.query('SELECT id, stock FROM products WHERE id IN (?) ORDER BY id', [productIds]);
    const st = new Map(rows.map((x: any) => [x.id, Number(x.stock)]));
    assert.equal(st.get(CA), 8, 'A: 10 − 1 sold − 1 assembled');
    assert.equal(st.get(CB), 7, 'B: 10 − 1 sold − 2 assembled');
    assert.equal(st.get(CP), 1, 'P: +1');
  } finally {
    for (const c of [conn1, conn2]) {
      try { await c.rollback(); } catch { /* already committed */ }
      try { await c.query('SET SESSION innodb_lock_wait_timeout = DEFAULT'); } catch { /* ignore */ }
      c.release();
    }
    try {
      if (logId) {
        await seedConn.query('DELETE FROM package_assembly_log_components WHERE log_id = ?', [logId]);
        await seedConn.query('DELETE FROM package_assembly_logs WHERE id = ?', [logId]);
      }
      await seedConn.query('DELETE FROM stock_movements WHERE product_id IN (?)', [productIds]);
      await seedConn.query('DELETE FROM inventory_batches WHERE product_id IN (?)', [productIds]);
      await seedConn.query('DELETE FROM product_package_components WHERE id IN (?)', [recipeIds]);
      await seedConn.query('DELETE FROM product_selling_units WHERE id IN (?)', [unitIds]);
      await seedConn.query('DELETE FROM products WHERE id IN (?)', [productIds]);
    } finally {
      seedConn.release();
    }
  }

  console.log('✓ package-assembly');
})().catch((e) => {
  console.error('Test failed:', e);
  process.exit(1);
});
