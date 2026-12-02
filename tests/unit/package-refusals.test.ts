import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { query, withTransaction } from '../../lib/mysql';
import { assertNoPackages } from '../../lib/package-components-db';
import {
  PACKAGE_SALES_REFUSAL, PACKAGE_STOCK_REFUSAL, PACKAGE_WHOLE_STOCK_MESSAGE, isPackageRefusal,
} from '../../lib/package-components';
import { processBadOrderCreation } from '../../lib/bad-order-actions';
import { processPurchaseOrderCreation, processPurchaseOrderReceipt } from '../../lib/purchase-actions';
import { repackSellingUnits } from '../../app/(app)/inventory/repackaging/actions';
import { adjustStock } from '../../app/(app)/inventory/history/actions';
import { breakPack, consolidatePack } from '../../app/(app)/products/actions';
import { TransferStockService } from '../../src/infrastructure/services/TransferStockService';
import { CompleteStockCountUseCase } from '../../src/core/inventory/application/CompleteStockCountUseCase';
import { CreateSaleUseCase } from '../../src/core/sales/application/CreateSaleUseCase';
import { MySqlStockCountRepository } from '../../src/infrastructure/repositories/MySqlStockCountRepository';
import { MySqlSaleRepository } from '../../src/infrastructure/repositories/MySqlSaleRepository';
import { InventorySyncService } from '../../src/infrastructure/services/InventorySyncService';
import { POST as ordersPost } from '../../app/api/sales/orders/route';
import { PUT as ordersPut } from '../../app/api/sales/orders/[id]/route';
import { POST as deliverPost } from '../../app/api/sales/orders/[id]/deliver/route';
import { POST as invoicesPost } from '../../app/api/sales/invoices/route';
import { POST as transactionsPost } from '../../app/api/sales/transactions/route';
import { POST as salesPost } from '../../app/api/sales/route';
import { POST as exchangesPost } from '../../app/api/sales/exchanges/route';
import { POST as adjustmentPost } from '../../app/api/stock-adjustments/route';
import { POST as bulkAdjustPost } from '../../app/api/inventory/adjust/bulk/route';
import { POST as badOrderPost } from '../../app/api/bad-orders/route';
import { POST as transferPost } from '../../app/api/inventory/transfer/route';
import { POST as bulkTransferPost } from '../../app/api/inventory/transfer/bulk/route';
import { POST as stockCountCompletePost } from '../../app/api/inventory/stock-counts/[id]/complete/route';
import { POST as stockCountCreatePost } from '../../app/api/inventory/stock-counts/route';
import { POST as purchaseOrderPost } from '../../app/api/purchase-orders/route';
import { PATCH as purchaseOrderPatch } from '../../app/api/purchase-orders/[id]/route';

// A package has no stock and is only sold from the POS, so every OTHER sales
// path and every stock path must refuse one BEFORE writing anything: no order /
// invoice / receipt number burned, no approval-queue row, no stock movement.
//
// The writers commit on their own connections, so this test cannot roll back.
// Everything it creates carries the TEST-PKG7- prefix and is removed in
// `finally` (and up front, in case an earlier run died half way).

const P = 'TEST-PKG7-';
const WH = `${P}WH`;
const WH2 = `${P}WH2`;
const PKG = `${P}PKG`;
const STD = `${P}STD`;
const SUP = `${P}SUP`;
const CUST = `${P}CUST`;
const U_PKG = `${P}U-PKG`;
const U_PKG_CASE = `${P}U-PKGCASE`;
const U_STD = `${P}U-STD`;

// Stock counts created through the route get a generated id; each is removed by
// that exact id.
const createdCountIds: string[] = [];

// Deletes by EXACT primary key, found by a plain (non-locking) read first. A
// locking `DELETE ... WHERE x LIKE 'TEST-PKG7-%'` range-scans the index and
// next-key-locks the neighbouring rows, which belong to other unit tests running
// concurrently in their own open transactions (that deadlocked the shared runner).
async function deleteByIds(table: string, where: string, params: unknown[]) {
  const rows: any = await query(`SELECT id FROM ${table} WHERE ${where}`, params);
  const ids = (rows || []).map((r: any) => r.id);
  if (ids.length > 0) await query(`DELETE FROM ${table} WHERE id IN (?)`, [ids]);
}

async function cleanup() {
  const products = [PKG, STD];
  await deleteByIds('approval_queue', 'transaction_data LIKE ?', [`%${P}%`]);
  await deleteByIds('bad_orders', 'id IN (SELECT bad_order_id FROM bad_order_items WHERE product_id IN (?))', [products]);
  await deleteByIds('purchase_orders', 'supplier_id = ?', [SUP]);
  await deleteByIds('sales_orders', 'customer_id = ?', [CUST]);
  await deleteByIds('sales_invoices', 'customer_id = ?', [CUST]);
  await deleteByIds('sale_items', 'product_id IN (?)', [products]);
  await deleteByIds('sales_transactions', 'id LIKE ?', [`${P}%`]);
  await deleteByIds('stock_counts', 'id IN (?)', [[`${P}COUNT`, `${P}COUNT-OK`, `${P}COUNT-DOWN`, `${P}COUNT-FRAC`, ...createdCountIds]]);
  await deleteByIds('stock_adjustments', 'product_id IN (?)', [products]);
  await deleteByIds('stock_movements', 'product_id IN (?)', [products]);
  await deleteByIds('inventory_batches', 'product_id IN (?)', [products]);
  await deleteByIds('products', 'id IN (?)', [products]);
  await deleteByIds('customers', 'id = ?', [CUST]);
  await deleteByIds('suppliers', 'id = ?', [SUP]);
  await deleteByIds('warehouses', 'id IN (?)', [[WH, WH2]]);
}

const insProduct = (id: string, name: string, type: string, stock: number) =>
  query(
    `INSERT INTO products (id, name, sku, stock, cost, price, type, unit_of_measure, warehouse_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, 5, 10, ?, 'Piece', ?, NOW(), NOW())`,
    [id, name, id, stock, type, WH],
  );
const insUnit = (id: string, productId: string, name: string, factor: number, isBase: number) =>
  query(
    `INSERT INTO product_selling_units (id, product_id, name, factor, cost, price, is_base, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, 10, ?, NOW(), NOW())`,
    [id, productId, name, factor, isBase],
  );

const count = async (sql: string, params: any[] = []) =>
  Number(((await query(sql, params)) as any[])[0].n);
const stockOf = async (id: string) =>
  Number(((await query(`SELECT stock FROM products WHERE id = ?`, [id])) as any[])[0].stock);
const counters = async () =>
  JSON.stringify(((await query(`SELECT * FROM transaction_references WHERE id = 1`)) as any[])[0]);

/**
 * Everything a refused request must leave untouched.
 *
 * Every figure is scoped to this test's own data (TEST-PKG7- rows): run.ts
 * imports every unit test into one process and they run concurrently, so a
 * global COUNT(*) or the shared SI/OR counters move for reasons that have
 * nothing to do with the request under test. The counters are only compared
 * when this file runs on its own (`npx tsx tests/unit/package-refusals.test.ts`),
 * which is where "no number was allocated" can be asserted without noise.
 */
const STANDALONE = require.main === module;
async function snapshot() {
  return {
    counters: STANDALONE ? await counters() : null,
    approvalQueue: await count(`SELECT COUNT(*) AS n FROM approval_queue WHERE transaction_data LIKE ?`, [`%${P}%`]),
    movements: await count(`SELECT COUNT(*) AS n FROM stock_movements WHERE product_id LIKE ?`, [`${P}%`]),
    saleItems: await count(`SELECT COUNT(*) AS n FROM sale_items WHERE product_id LIKE ?`, [`${P}%`]),
    salesOrders: await count(`SELECT COUNT(*) AS n FROM sales_orders WHERE customer_id = ?`, [CUST]),
    salesInvoices: await count(`SELECT COUNT(*) AS n FROM sales_invoices WHERE customer_id = ?`, [CUST]),
    badOrders: await count(`SELECT COUNT(*) AS n FROM bad_order_items WHERE product_id LIKE ?`, [`${P}%`]),
    purchaseOrders: await count(`SELECT COUNT(*) AS n FROM purchase_orders WHERE supplier_id = ?`, [SUP]),
    adjustments: await count(`SELECT COUNT(*) AS n FROM stock_adjustments WHERE product_id LIKE ?`, [`${P}%`]),
    transfers: await count(`SELECT COUNT(*) AS n FROM inventory_transfer_items WHERE product_id LIKE ?`, [`${P}%`]),
    repackLogs: await count(`SELECT COUNT(*) AS n FROM repackaging_logs WHERE source_product_id LIKE ?`, [`${P}%`]),
    pkgStock: await stockOf(PKG),
    stdStock: await stockOf(STD),
  };
}

async function call(handler: (...a: any[]) => Promise<Response>, body: unknown, ctx?: unknown) {
  const req = new NextRequest('http://localhost/api/test', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const res = await handler(req, ctx);
  return { status: res.status, body: (await res.json()) as any };
}

(async () => {
  await cleanup();
  try {
    await query(`INSERT INTO warehouses (id, name, created_at, updated_at) VALUES (?, ?, NOW(), NOW()), (?, ?, NOW(), NOW())`, [
      WH, `${P}STORE`, WH2, `${P}BODEGA`,
    ]);
    await query(`INSERT INTO suppliers (id, name) VALUES (?, ?)`, [SUP, `${P}Supplier`]);
    await query(`INSERT INTO customers (id, name) VALUES (?, ?)`, [CUST, `${P}Customer`]);
    await insProduct(PKG, 'Test Package', 'package', 0);
    await insProduct(STD, 'Test Standard', 'standard', 50);
    await insUnit(U_PKG, PKG, 'Piece', 1, 1);
    await insUnit(U_PKG_CASE, PKG, 'Case', 6, 0);
    await insUnit(U_STD, STD, 'Piece', 1, 1);

    const refusedHttp = async (
      label: string,
      run: () => Promise<{ status: number; body: any }>,
      message: string,
    ) => {
      const before = await snapshot();
      const r = await run();
      assert.equal(r.status, 400, `${label}: HTTP 400, got ${r.status} ${JSON.stringify(r.body)}`);
      assert.equal(r.body.success, false, `${label}: success false`);
      assert.equal(r.body.error, message, `${label}: exact refusal message`);
      assert.deepEqual(await snapshot(), before, `${label}: wrote nothing (numbers, queue, stock, rows)`);
    };

    // ─── the guard itself ────────────────────────────────────────────────
    await assert.rejects(
      () => assertNoPackages([PKG, STD], PACKAGE_STOCK_REFUSAL),
      (e: any) => e.message === PACKAGE_STOCK_REFUSAL,
      'a payload containing a package is refused with the exact message',
    );
    await assertNoPackages([STD], PACKAGE_STOCK_REFUSAL);
    assert.equal(isPackageRefusal(new Error(PACKAGE_STOCK_REFUSAL)), true);
    assert.equal(isPackageRefusal(new Error(PACKAGE_SALES_REFUSAL)), true);
    assert.equal(isPackageRefusal(new Error(PACKAGE_WHOLE_STOCK_MESSAGE)), true, 'a fractional package quantity answers 400 too');
    assert.equal(PACKAGE_WHOLE_STOCK_MESSAGE, 'Package stock must be a whole number.');
    assert.equal(isPackageRefusal(new Error('connection lost')), false, 'a real failure is not a refusal');
    assert.equal(isPackageRefusal(PACKAGE_STOCK_REFUSAL), false, 'only Errors count');

    // ─── stock paths: lib functions ──────────────────────────────────────
    {
      const before = await snapshot();
      const r: any = await processBadOrderCreation(
        { items: [{ productId: PKG, productName: 'Test Package', quantity: 1, cost: 5, reason: 'Damaged' }] },
        'tester',
      );
      assert.equal(r.success, false, 'processBadOrderCreation refuses a package');
      assert.equal(r.error, PACKAGE_STOCK_REFUSAL);
      assert.deepEqual(await snapshot(), before, 'no bad_orders row, no stock movement');
    }
    {
      const before = await snapshot();
      await assert.rejects(
        () => processPurchaseOrderCreation({
          supplierId: SUP, supplierName: 'Sup', date: new Date().toISOString(), purchaseType: 'Order', status: 'Pending',
          items: [{ productId: PKG, productName: 'Test Package', quantity: 1, cost: 5 }],
        }),
        (e: any) => e.message === PACKAGE_STOCK_REFUSAL,
      );
      assert.deepEqual(await snapshot(), before, 'no purchase_orders row');
    }
    {
      // Receipt guard runs before the order is even looked up, so the refusal
      // (not "Purchase order not found") proves the guard is what fired.
      await assert.rejects(
        () => processPurchaseOrderReceipt('po_missing', { receivedItems: [{ productId: PKG, quantity: 1 }] }),
        (e: any) => e.message === PACKAGE_STOCK_REFUSAL,
      );
      await assert.rejects(
        () => processPurchaseOrderReceipt('po_missing', { receivedItems: [{ productId: STD, quantity: 1 }] }),
        (e: any) => e.message === 'Purchase order not found',
        'a standard product passes the guard',
      );
    }
    {
      const before = await snapshot();
      const bp: any = await breakPack(PKG, null, 1);
      assert.equal(bp.success, false, 'break pack refuses a package');
      assert.equal(bp.message, PACKAGE_STOCK_REFUSAL);
      const cp: any = await consolidatePack(PKG, null, 1);
      assert.equal(cp.success, false, 'consolidate refuses a package');
      assert.equal(cp.message, PACKAGE_STOCK_REFUSAL);
      assert.deepEqual(await snapshot(), before);
    }
    {
      const before = await snapshot();
      const r = await repackSellingUnits({ productId: PKG, fromUnitId: U_PKG_CASE, toUnitId: U_PKG, quantity: 1 });
      assert.equal(r.success, false, 'repackaging refuses a package');
      assert.equal(r.message, PACKAGE_STOCK_REFUSAL);
      assert.deepEqual(await snapshot(), before);
    }
    {
      const before = await snapshot();
      await assert.rejects(
        () => withTransaction(async (connection) => {
          await new TransferStockService().syncFamilyStockDuringTransfer('trf_x', PKG, WH2, 1, undefined, connection);
        }),
        (e: any) => e.message === PACKAGE_STOCK_REFUSAL,
      );
      assert.deepEqual(await snapshot(), before, 'no stock moved in either warehouse');
    }

    // ─── stock adjustments and counts now ACCEPT a package ───────────────
    // A package carries real wrapped stock (batches made by assembly, sold first
    // at the POS), so a manual adjustment or a physical count must be able to
    // correct it: the stock changes, an 'adjustment' movement is written, a batch
    // is created for an increase and FIFO is consumed for a decrease. Wrapped
    // stock stays a whole number. Running state: PKG stock after each step.
    const batchSum = async (id: string) =>
      Number(((await query(`SELECT COALESCE(SUM(quantity_remaining), 0) AS n FROM inventory_batches WHERE product_id = ?`, [id])) as any[])[0].n);
    const adjustmentMovements = async (id: string, ref?: string) =>
      (await query(
        `SELECT quantity_change, previous_stock, new_stock, reference_id FROM stock_movements
          WHERE product_id = ? AND movement_type = 'adjustment' ${ref ? 'AND reference_id = ?' : ''} ORDER BY created_at, id`,
        ref ? [id, ref] : [id],
      )) as any[];
    const assertWholeRefused = async (label: string, run: () => Promise<any>) => {
      const before = await snapshot();
      const batches = await batchSum(PKG);
      await run();
      assert.deepEqual(await snapshot(), before, `${label}: wrote nothing`);
      assert.equal(await batchSum(PKG), batches, `${label}: no batch touched`);
    };

    assert.equal(await stockOf(PKG), 0);
    {
      // adjustStock (the Adjust Stock dialog)
      const r: any = await adjustStock(PKG, 5, 'Found');
      assert.equal(r.success, true, `the Adjust Stock dialog accepts a package: ${JSON.stringify(r)}`);
      assert.equal(await stockOf(PKG), 5, 'wrapped stock went up');
      assert.equal(await batchSum(PKG), 5, 'an increase creates a batch');
      const moves = await adjustmentMovements(PKG);
      assert.deepEqual(moves.map((m) => [Number(m.quantity_change), Number(m.previous_stock), Number(m.new_stock)]), [[5, 0, 5]], "one 'adjustment' movement");

      const down: any = await adjustStock(PKG, -2, 'Lost');
      assert.equal(down.success, true, 'and a decrease');
      assert.equal(await stockOf(PKG), 3);
      assert.equal(await batchSum(PKG), 3, 'a decrease consumes the batch FIFO');

      await assertWholeRefused('adjustStock +1.5', async () => {
        const f: any = await adjustStock(PKG, 1.5, 'Half');
        assert.equal(f.success, false);
        assert.equal(f.error, PACKAGE_WHOLE_STOCK_MESSAGE);
      });
      await assertWholeRefused('adjustStock -0.5', async () => {
        const f: any = await adjustStock(PKG, -0.5, 'Half');
        assert.equal(f.success, false);
        assert.equal(f.error, PACKAGE_WHOLE_STOCK_MESSAGE);
      });
      assert.equal(await stockOf(PKG), 3);

      // An ordinary product still takes a fractional adjustment (stock is DECIMAL).
      const frac: any = await adjustStock(STD, 0.5, 'Weighed');
      assert.equal(frac.success, true, 'a standard product is not held to whole numbers');
      await query(`UPDATE products SET stock = 50 WHERE id = ?`, [STD]);
    }

    // ─── stock paths: routes ─────────────────────────────────────────────
    {
      const r = await call(adjustmentPost, { productId: PKG, quantity: 4, reason: 'Found' });
      assert.equal(r.status, 200, `stock-adjustments accepts a package: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.success, true);
      assert.equal(await stockOf(PKG), 7);
      assert.equal(await batchSum(PKG), 7);
      const id = r.body.data.id;
      assert.deepEqual((await adjustmentMovements(PKG, id)).map((m) => Number(m.quantity_change)), [4]);
      const down = await call(adjustmentPost, { productId: PKG, quantity: -1, reason: 'Lost' });
      assert.equal(down.status, 200);
      assert.equal(await stockOf(PKG), 6);
      assert.equal(await batchSum(PKG), 6);
    }
    await refusedHttp('stock-adjustments (fraction)', () =>
      call(adjustmentPost, { productId: PKG, quantity: 2.5, reason: 'Half' }), PACKAGE_WHOLE_STOCK_MESSAGE);
    {
      // bulk adjust: add and remove
      const add = await call(bulkAdjustPost, { adjustments: [{ productId: STD, quantity: 1, reason: 'x' }, { productId: PKG, quantity: 2, reason: 'x' }] });
      assert.equal(add.status, 200, `bulk adjust accepts a package: ${JSON.stringify(add.body)}`);
      assert.equal(await stockOf(PKG), 8);
      assert.equal(await stockOf(STD), 51);
      assert.equal(await batchSum(PKG), 8);
      const remove = await call(bulkAdjustPost, { adjustmentType: 'remove', adjustments: [{ productId: PKG, quantity: 3, reason: 'x' }] });
      assert.equal(remove.status, 200, JSON.stringify(remove.body));
      assert.equal(await stockOf(PKG), 5);
      assert.equal(await batchSum(PKG), 5);
      await query(`UPDATE products SET stock = 50 WHERE id = ?`, [STD]);
    }
    await refusedHttp('bulk adjust (fraction on the package, valid line beside it)', () =>
      call(bulkAdjustPost, { adjustments: [{ productId: STD, quantity: 1, reason: 'x' }, { productId: PKG, quantity: 1.5, reason: 'x' }] }),
      PACKAGE_WHOLE_STOCK_MESSAGE);
    {
      // A fractional line for a STANDARD product beside whole ones is still fine.
      const ok = await call(bulkAdjustPost, { adjustments: [{ productId: STD, quantity: 0.5, reason: 'x' }] });
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      await query(`UPDATE products SET stock = 50 WHERE id = ?`, [STD]);
    }
    await refusedHttp('bulk adjust (transfer)', () =>
      call(bulkAdjustPost, {
        adjustmentType: 'transfer', warehouseId: WH, targetWarehouseId: WH2,
        adjustments: [{ productId: PKG, quantity: 1, reason: 'x' }],
      }), PACKAGE_STOCK_REFUSAL);

    // ─── stock counts: creation includes a package; completion adjusts it ─
    {
      const created = await call(stockCountCreatePost, { name: `${P}created`, warehouseId: WH });
      assert.equal(created.status, 200, JSON.stringify(created.body));
      const countId: string = created.body.data.id;
      createdCountIds.push(countId);
      const items = (await query(
        `SELECT product_id, snapshot_quantity FROM stock_count_items WHERE stock_count_id = ?`, [countId],
      )) as any[];
      const byProduct = new Map(items.map((i) => [i.product_id, Number(i.snapshot_quantity)]));
      assert.equal(byProduct.get(PKG), 5, 'the package is in the count, snapshotted at its wrapped stock');
      assert.equal(byProduct.get(STD), 50, 'and the standard product still is');
    }
    {
      const repo = new MySqlStockCountRepository();
      const mkCount = (id: string, snapshot: number, counted: number) => repo.create({
        id, name: `${P}count`, status: 'in_progress', warehouseId: WH, createdBy: 'tester',
        items: [{ id: `${id}-I`, stockCountId: id, productId: PKG, snapshotQuantity: snapshot, countedQuantity: counted }],
      } as any);

      // A whole count above the system figure: through the route.
      const up = `${P}COUNT-OK`;
      await mkCount(up, 5, 9);
      const done = await call(stockCountCompletePost, { completedBy: 'tester' }, { params: Promise.resolve({ id: up }) });
      assert.equal(done.status, 200, `stock-count completion accepts a package: ${JSON.stringify(done.body)}`);
      assert.equal(await stockOf(PKG), 9, 'the count raised wrapped stock to the counted figure');
      assert.equal(await batchSum(PKG), 9, 'a batch was created for the surplus');
      assert.deepEqual((await adjustmentMovements(PKG, up)).map((m) => [Number(m.quantity_change), Number(m.new_stock)]), [[4, 9]]);
      assert.equal(((await query(`SELECT status FROM stock_counts WHERE id = ?`, [up])) as any[])[0].status, 'completed');

      // A count below it: through the use case; FIFO is consumed.
      const down = `${P}COUNT-DOWN`;
      createdCountIds.push(down);
      await mkCount(down, 9, 6);
      await new CompleteStockCountUseCase(repo).execute(down);
      assert.equal(await stockOf(PKG), 6);
      assert.equal(await batchSum(PKG), 6, 'the shortfall was taken from the batches FIFO');

      // A fractional counted figure is refused; the count stays open and nothing is written.
      const frac = `${P}COUNT-FRAC`;
      await mkCount(frac, 6, 6.5);
      const before = await snapshot();
      const batches = await batchSum(PKG);
      await assert.rejects(
        () => new CompleteStockCountUseCase(repo).execute(frac),
        (e: any) => e.message === PACKAGE_WHOLE_STOCK_MESSAGE,
      );
      assert.deepEqual(await snapshot(), before);
      assert.equal(await batchSum(PKG), batches);
      assert.equal(((await query(`SELECT status FROM stock_counts WHERE id = ?`, [frac])) as any[])[0].status, 'in_progress', 'the count stays open');
      await refusedHttp('stock-counts complete (fraction)', () =>
        call(stockCountCompletePost, { completedBy: 'tester' }, { params: Promise.resolve({ id: frac }) }),
        PACKAGE_WHOLE_STOCK_MESSAGE);
    }

    await refusedHttp('bad-orders', () =>
      call(badOrderPost, { items: [{ productId: PKG, productName: 'Test Package', quantity: 1, cost: 5, reason: 'Damaged' }] }),
      PACKAGE_STOCK_REFUSAL);
    await refusedHttp('transfer', () =>
      call(transferPost, { productId: PKG, quantity: 1, fromWarehouseId: WH, toWarehouseId: WH2 }), PACKAGE_STOCK_REFUSAL);
    await refusedHttp('transfer (items[])', () =>
      call(transferPost, { sourceWarehouseId: WH, targetWarehouseId: WH2, items: [{ productId: PKG, productName: 'P', quantity: 1 }] }),
      PACKAGE_STOCK_REFUSAL);
    await refusedHttp('transfer bulk', () =>
      call(bulkTransferPost, { transfers: [{ sourceProductId: PKG, sourceWarehouseId: WH, targetWarehouseId: WH2, quantity: 1 }] }),
      PACKAGE_STOCK_REFUSAL);
    await refusedHttp('purchase-orders', () =>
      call(purchaseOrderPost, {
        supplierId: SUP, supplierName: 'Sup', purchaseType: 'Order', status: 'Pending',
        items: [{ productId: PKG, productName: 'Test Package', quantity: 1, cost: 5 }],
      }), PACKAGE_STOCK_REFUSAL);

    await refusedHttp('purchase-orders PATCH (items)', () =>
      call(purchaseOrderPatch, { items: [{ productId: PKG, productName: 'Test Package', quantity: 1, cost: 5 }] }, { params: Promise.resolve({ id: `${P}PO-NONE` }) }),
      PACKAGE_STOCK_REFUSAL);
    await refusedHttp('purchase-orders PATCH (receive)', () =>
      call(purchaseOrderPatch, { status: 'Received', receivedItems: [{ productId: PKG, quantity: 1 }] }, { params: Promise.resolve({ id: `${P}PO-NONE` }) }),
      PACKAGE_STOCK_REFUSAL);

    // ─── sales paths ─────────────────────────────────────────────────────
    const line = { product: { id: PKG, name: 'Test Package' }, quantity: 1, price: 10, vatable: false };
    await refusedHttp('sales orders POST', () =>
      call(ordersPost, { customer: { id: CUST }, paymentMethod: 'CASH', items: [line] }), PACKAGE_SALES_REFUSAL);
    await refusedHttp('sales orders PUT', () =>
      call(ordersPut, { customer: { id: CUST }, paymentMethod: 'CASH', items: [line] }, { params: { id: `${P}SO-NONE` } }),
      PACKAGE_SALES_REFUSAL);
    await refusedHttp('sales POST (invoice)', () =>
      call(salesPost, { customer: { id: CUST, name: 'c' }, invoiceDate: '2026-12-01', paymentMethod: 'CHARGE', status: 'Pending', items: [line] }),
      PACKAGE_SALES_REFUSAL);
    await refusedHttp('sales transactions POST', () =>
      call(transactionsPost, { items: [{ id: PKG, name: 'Test Package', quantity: 1, price: 10 }], paymentMethod: 'CASH', totalDue: 10 }),
      PACKAGE_SALES_REFUSAL);

    // A sales order already holding a package line (e.g. written before this
    // guard existed) can be neither delivered nor invoiced.
    for (const [suffix, status] of [['PEND', 'Pending'], ['DELV', 'Delivered']]) {
      const so = `${P}SO-${suffix}`;
      await query(
        `INSERT INTO sales_orders (id, customer_id, order_date, reference, total, status) VALUES (?, ?, CURDATE(), ?, 10, ?)`,
        [so, CUST, `${P}REF-${suffix}`, status],
      );
      await query(
        `INSERT INTO sales_order_items (id, sales_order_id, product_id, product_name, quantity, price) VALUES (?, ?, ?, 'Test Package', 1, 10)`,
        [`${P}SOI-${suffix}`, so, PKG],
      );
    }
    await refusedHttp('sales orders deliver', () =>
      call(deliverPost, {}, { params: { id: `${P}SO-PEND` } }), PACKAGE_SALES_REFUSAL);
    assert.equal(
      ((await query(`SELECT status FROM sales_orders WHERE id = ?`, [`${P}SO-PEND`])) as any[])[0].status,
      'Pending',
      'an undelivered order stays Pending',
    );
    await refusedHttp('sales invoices POST', () =>
      call(invoicesPost, { orderId: `${P}SO-DELV` }), PACKAGE_SALES_REFUSAL);
    assert.equal(
      ((await query(`SELECT status FROM sales_orders WHERE id = ?`, [`${P}SO-DELV`])) as any[])[0].status,
      'Delivered',
      'an uninvoiced order stays Delivered',
    );

    // CreateSaleUseCase refuses before it allocates the SI / OR numbers.
    {
      const before = await snapshot();
      await assert.rejects(
        () => new CreateSaleUseCase(new MySqlSaleRepository(), new InventorySyncService()).execute({
          customer: { id: CUST, name: 'c' }, invoiceDate: '2026-12-01', paymentMethod: 'CHARGE', status: 'Pending', items: [line],
        }),
        (e: any) => e.message === PACKAGE_SALES_REFUSAL,
      );
      assert.deepEqual(await snapshot(), before, 'no SI/OR number burned');
    }

    // Exchanges: the package may be the returned item OR the replacement.
    const exSale = `${P}SALE-EX`;
    await query(`INSERT INTO sales_transactions (id, total, created_at, updated_at) VALUES (?, 20, NOW(), NOW())`, [exSale]);
    await query(
      `INSERT INTO sale_items (id, sale_id, product_id, product_name, quantity, price) VALUES (?, ?, ?, 'Test Package', 1, 10), (?, ?, ?, 'Test Standard', 1, 10)`,
      [`${exSale}-ITEM-1`, exSale, PKG, `${exSale}-ITEM-2`, exSale, STD],
    );
    const unit = (productId: string) => ({ productId, productName: 'x', quantity: 1, price: 10 });
    await refusedHttp('exchange (returned item is a package)', () =>
      call(exchangesPost, { saleId: exSale, userId: 'tester', returnItem: unit(PKG), newItem: unit(STD) }),
      PACKAGE_SALES_REFUSAL);
    await refusedHttp('exchange (replacement is a package)', () =>
      call(exchangesPost, { saleId: exSale, userId: 'tester', returnItem: unit(STD), newItem: unit(PKG) }),
      PACKAGE_SALES_REFUSAL);
  } finally {
    await cleanup();
  }

  console.log('✓ package-refusals');
})().catch((e) => {
  console.error('Test failed:', e);
  process.exit(1);
});
