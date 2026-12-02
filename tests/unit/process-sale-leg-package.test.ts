/**
 * Selling a package product (bundle) through processSaleLeg, and through the
 * checkout's up-front lock + prefetch (lockCartProducts).
 *
 * A package holds no stock of its own: its sale_items row is written once and
 * each component is deducted through the normal FIFO + stock-movement path,
 * then snapshotted into sale_item_package_components.
 *
 * Ids use the TEST-PKG-SL- prefix so they cannot collide with
 * package-components-db.test.ts, which runs concurrently in its own
 * transaction against the same database.
 */
import assert from 'node:assert/strict';
import { withTransaction } from '../../lib/mysql';
import { processSaleLeg } from '../../lib/pos/process-sale-leg';
import { lockCartProducts } from '../../lib/pos/checkout-cart-lock';

const near = (a: unknown, b: number) => Math.abs(Number(a) - b) < 1e-6;

(async () => {
  await withTransaction(async (connection) => {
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

    // --- seed: package P = A ×1 piece + B ×1 case (of 12) -----------------
    await insProduct('TEST-PKG-SL-P', 'Noche Buena', 'package', 0, null);
    await insUnit('TEST-PKG-SL-U-P', 'TEST-PKG-SL-P', 'Piece', 1, 1);
    await insProduct('TEST-PKG-SL-A', 'Pkg Spaghetti', 'standard', 10, 40);
    await insUnit('TEST-PKG-SL-U-A', 'TEST-PKG-SL-A', 'Piece', 1, 1);
    await insBatch('TEST-PKG-SL-BATCH-A', 'TEST-PKG-SL-A', 10, 40);
    await insProduct('TEST-PKG-SL-B', 'Pkg Sauce Sachet', 'standard', 24, 2.5);
    await insUnit('TEST-PKG-SL-U-B', 'TEST-PKG-SL-B', 'Piece', 1, 1);
    await insUnit('TEST-PKG-SL-U-BCASE', 'TEST-PKG-SL-B', 'Case', 12, 0);
    await insBatch('TEST-PKG-SL-BATCH-B', 'TEST-PKG-SL-B', 24, 2.5);
    await insRecipe('TEST-PKG-SL-R1', 'TEST-PKG-SL-P', 'TEST-PKG-SL-A', 'TEST-PKG-SL-U-A', 1, 1);
    await insRecipe('TEST-PKG-SL-R2', 'TEST-PKG-SL-P', 'TEST-PKG-SL-B', 'TEST-PKG-SL-U-BCASE', 1, 2);

    // --- sell 2 packages, no prefetch (the fallback load path) ------------
    const saleId = 'TEST-PKG-SL-SALE-1';
    await insSale(saleId);
    const r = await processSaleLeg(connection, {
      item: { id: 'TEST-PKG-SL-P', name: 'Noche Buena', quantity: 2, price: 999 },
      saleId,
      itemIndex: 0,
      oversellBlock: true,
    });
    assert.equal(r.isPackageItem, true, 'a package line reports isPackageItem');
    assert.equal(r.isServiceItem, false);
    assert.equal(r.unitId, 'TEST-PKG-SL-U-P', "the package's own base unit is recorded");
    assert.equal(r.factor, 1);

    assert.equal(await stockOf('TEST-PKG-SL-A'), 8, 'A: 10 - 2×1');
    assert.equal(await stockOf('TEST-PKG-SL-B'), 0, 'B: 24 - 2×1 case×12');
    assert.equal(await stockOf('TEST-PKG-SL-P'), 0, "the package's own stock is never written");

    const [lines]: any = await connection.query(
      'SELECT id, product_id, quantity, cost_at_sale, batch_source FROM sale_items WHERE sale_id = ?',
      [saleId],
    );
    assert.equal(lines.length, 1, 'exactly one sale_items row: the package');
    assert.equal(lines[0].product_id, 'TEST-PKG-SL-P');
    assert.equal(Number(lines[0].quantity), 2);
    // The line cost is 2 × (40 + 12 × 2.5) = 140 in total. sale_items.cost_at_sale
    // is per SELLING unit (like price), so the stored figure is 140 / 2 = 70.
    assert.ok(near(lines[0].cost_at_sale, 70), `package cost_at_sale per unit must be 70, got ${lines[0].cost_at_sale}`);
    assert.ok(near(r.costAtSale, 70), `result costAtSale must be 70, got ${r.costAtSale}`);

    const [comps]: any = await connection.query(
      `SELECT id, component_product_id, component_product_name, selling_unit_id, selling_unit_name,
              selling_unit_factor, quantity_base, cost_at_sale, batch_source
         FROM sale_item_package_components WHERE sale_item_id = ? ORDER BY id`,
      [r.itemId],
    );
    assert.equal(comps.length, 2, 'one snapshot row per component');
    const [ca, cb] = comps;
    assert.equal(ca.id, `${r.itemId}-C1`);
    assert.equal(cb.id, `${r.itemId}-C2`);
    assert.equal(ca.component_product_id, 'TEST-PKG-SL-A');
    assert.equal(ca.component_product_name, 'Pkg Spaghetti');
    assert.ok(near(ca.quantity_base, 2));
    assert.ok(near(ca.selling_unit_factor, 1));
    assert.ok(near(ca.cost_at_sale, 80), `A snapshot holds the line total 2×40 = 80, got ${ca.cost_at_sale}`);
    assert.equal(cb.component_product_id, 'TEST-PKG-SL-B');
    assert.equal(cb.selling_unit_id, 'TEST-PKG-SL-U-BCASE');
    assert.equal(cb.selling_unit_name, 'Case');
    assert.ok(near(cb.quantity_base, 24));
    assert.ok(near(cb.selling_unit_factor, 12));
    assert.ok(near(cb.cost_at_sale, 60), `B snapshot holds the line total 24×2.5 = 60, got ${cb.cost_at_sale}`);
    assert.ok(cb.batch_source && JSON.parse(cb.batch_source)[0].batchId === 'TEST-PKG-SL-BATCH-B',
      'the component snapshot records its own FIFO split');

    const [moves]: any = await connection.query(
      `SELECT product_id, quantity_change, notes FROM stock_movements
        WHERE reference_id = ? AND movement_type = 'sale' ORDER BY product_id`,
      [saleId],
    );
    assert.deepEqual(moves.map((m: any) => m.product_id), ['TEST-PKG-SL-A', 'TEST-PKG-SL-B'],
      'one sale movement per component, none for the package');
    for (const m of moves) {
      assert.ok(String(m.notes).includes('Package: Noche Buena'), `movement note names the package: ${m.notes}`);
    }

    // --- oversell: B has nothing left, so one more package must fail ------
    const saleId2 = 'TEST-PKG-SL-SALE-2';
    await insSale(saleId2);
    await assert.rejects(
      () => processSaleLeg(connection, {
        item: { id: 'TEST-PKG-SL-P', name: 'Noche Buena', quantity: 1, price: 999 },
        saleId: saleId2,
        itemIndex: 0,
        oversellBlock: true,
      }),
      (e: any) => {
        assert.ok(String(e.message).startsWith('Batch stock exhausted'), `keeps the prefix: ${e.message}`);
        assert.ok(String(e.message).includes('Pkg Sauce Sachet'), `names the short component: ${e.message}`);
        return true;
      },
    );

    // --- unknown cost: no batch and NULL cost -> package line cost NULL ---
    await insProduct('TEST-PKG-SL-Q', 'Unknown Cost Pack', 'package', 0, null);
    await insUnit('TEST-PKG-SL-U-Q', 'TEST-PKG-SL-Q', 'Piece', 1, 1);
    await insProduct('TEST-PKG-SL-C', 'Pkg Mystery Item', 'standard', 5, null);
    await insUnit('TEST-PKG-SL-U-C', 'TEST-PKG-SL-C', 'Piece', 1, 1);
    await insProduct('TEST-PKG-SL-D', 'Pkg Known Item', 'standard', 5, 3);
    await insUnit('TEST-PKG-SL-U-D', 'TEST-PKG-SL-D', 'Piece', 1, 1);
    await insBatch('TEST-PKG-SL-BATCH-D', 'TEST-PKG-SL-D', 5, 3);
    await insRecipe('TEST-PKG-SL-R3', 'TEST-PKG-SL-Q', 'TEST-PKG-SL-C', 'TEST-PKG-SL-U-C', 1, 1);
    await insRecipe('TEST-PKG-SL-R4', 'TEST-PKG-SL-Q', 'TEST-PKG-SL-D', 'TEST-PKG-SL-U-D', 1, 2);
    const saleId3 = 'TEST-PKG-SL-SALE-3';
    await insSale(saleId3);
    const rq = await processSaleLeg(connection, {
      item: { id: 'TEST-PKG-SL-Q', name: 'Unknown Cost Pack', quantity: 1, price: 50 },
      saleId: saleId3,
      itemIndex: 0,
      oversellBlock: false,
    });
    assert.equal(rq.costAtSale, null, 'one unknown component cost makes the package cost unknown');
    const [qLine]: any = await connection.query('SELECT cost_at_sale FROM sale_items WHERE id = ?', [rq.itemId]);
    assert.equal(qLine[0].cost_at_sale, null, 'stored NULL, never 0');
    const [qComps]: any = await connection.query(
      'SELECT component_product_id, cost_at_sale FROM sale_item_package_components WHERE sale_item_id = ? ORDER BY id',
      [rq.itemId],
    );
    assert.equal(qComps[0].cost_at_sale, null, 'the unknown component snapshots NULL');
    assert.ok(near(qComps[1].cost_at_sale, 3), 'the known component still snapshots its own cost');

    // --- checkout level: package P2 ×1 AND its component A2 ×1 alone ------
    await insProduct('TEST-PKG-SL-P2', 'Checkout Bundle', 'package', 0, null);
    await insUnit('TEST-PKG-SL-U-P2', 'TEST-PKG-SL-P2', 'Piece', 1, 1);
    await insProduct('TEST-PKG-SL-A2', 'Pkg Bihon', 'standard', 10, 20);
    await insUnit('TEST-PKG-SL-U-A2', 'TEST-PKG-SL-A2', 'Piece', 1, 1);
    await insBatch('TEST-PKG-SL-BATCH-A2', 'TEST-PKG-SL-A2', 10, 20);
    await insProduct('TEST-PKG-SL-B2', 'Pkg Calamansi', 'standard', 10, 1);
    await insUnit('TEST-PKG-SL-U-B2', 'TEST-PKG-SL-B2', 'Piece', 1, 1);
    await insBatch('TEST-PKG-SL-BATCH-B2', 'TEST-PKG-SL-B2', 10, 1);
    await insRecipe('TEST-PKG-SL-R5', 'TEST-PKG-SL-P2', 'TEST-PKG-SL-A2', 'TEST-PKG-SL-U-A2', 1, 1);
    await insRecipe('TEST-PKG-SL-R6', 'TEST-PKG-SL-P2', 'TEST-PKG-SL-B2', 'TEST-PKG-SL-U-B2', 3, 2);

    const cart = [
      { id: 'TEST-PKG-SL-P2', name: 'Checkout Bundle', quantity: 1, price: 100, type: 'package' },
      { id: 'TEST-PKG-SL-A2', name: 'Pkg Bihon', quantity: 1, price: 30, type: 'standard' },
    ];
    // The hinted package path: the route passes each line's preflight type.
    const locked = await lockCartProducts(connection, cart);
    assert.deepEqual(
      locked.lockedIds,
      ['TEST-PKG-SL-A2', 'TEST-PKG-SL-B2', 'TEST-PKG-SL-P2'],
      'component ids join the cart ids in ONE deduped, id-sorted lock set',
    );
    assert.equal(locked.packageComponents.get('TEST-PKG-SL-P2')?.length, 2);
    assert.ok(locked.products.has('TEST-PKG-SL-P2') && locked.products.has('TEST-PKG-SL-A2'));

    const saleId4 = 'TEST-PKG-SL-SALE-4';
    await insSale(saleId4);
    for (let i = 0; i < cart.length; i++) {
      await processSaleLeg(connection, {
        item: cart[i],
        saleId: saleId4,
        itemIndex: i,
        oversellBlock: true,
        prefetched: {
          products: locked.products,
          baseUnits: locked.baseUnits,
          packageComponents: locked.packageComponents,
        },
      });
    }
    assert.equal(await stockOf('TEST-PKG-SL-A2'), 8, 'A2 drops by 2: one through the package, one alone');
    assert.equal(await stockOf('TEST-PKG-SL-B2'), 7, 'B2 drops by 3 through the package');

    // --- checkout guard: a component marked Unavailable blocks the package -
    await insProduct('TEST-PKG-SL-P3', 'Blocked Bundle', 'package', 0, null);
    await insUnit('TEST-PKG-SL-U-P3', 'TEST-PKG-SL-P3', 'Piece', 1, 1);
    await insProduct('TEST-PKG-SL-X', 'Pkg Switched Off', 'standard', 10, 1, 'Unavailable');
    await insUnit('TEST-PKG-SL-U-X', 'TEST-PKG-SL-X', 'Piece', 1, 1);
    await insRecipe('TEST-PKG-SL-R7', 'TEST-PKG-SL-P3', 'TEST-PKG-SL-X', 'TEST-PKG-SL-U-X', 1, 1);
    await assert.rejects(
      () => lockCartProducts(connection, [{ id: 'TEST-PKG-SL-P3', type: 'package' }]),
      (e: any) => {
        assert.equal(e.productUnavailable, true, 'flagged so checkout answers 409 PRODUCT_UNAVAILABLE');
        assert.ok(String(e.message).includes('Pkg Switched Off'), `names the blocking component: ${e.message}`);
        return true;
      },
    );

    // The pre-existing check still fires for an unavailable cart product.
    await assert.rejects(
      () => lockCartProducts(connection, [{ id: 'TEST-PKG-SL-X', type: 'standard' }]),
      (e: any) => e.productUnavailable === true && String(e.message).includes('Pkg Switched Off'),
    );

    // --- a cart with no package hint makes no recipe query -----------------
    // It must make exactly the queries checkout made before packages existed:
    // the FOR UPDATE lock, the product prefetch, and the base units.
    const seenSql: string[] = [];
    const counting: any = Object.create(connection);
    counting.query = (...args: any[]) => {
      seenSql.push(String(args[0]));
      return (connection.query as any)(...args);
    };
    const plain = await lockCartProducts(counting, [
      { id: 'TEST-PKG-SL-D', type: 'standard' },
      { id: 'TEST-PKG-SL-A2', type: null },
    ]);
    assert.equal(plain.packageComponents.size, 0, 'no package hint, no recipes loaded');
    assert.deepEqual(plain.lockedIds, ['TEST-PKG-SL-A2', 'TEST-PKG-SL-D'], 'locks exactly its own ids');
    assert.equal(seenSql.length, 3, `lock + prefetch + base units only, got ${seenSql.length}: ${seenSql.join(' | ')}`);
    assert.ok(!seenSql.some((s) => /product_package_components|type\s*=\s*'package'/.test(s)),
      'no recipe or package-type query for a cart without packages');

    // --- a package line WITHOUT the hint is refused, no stock moves --------
    // Its type changed between the preflight read and the lock (or the hint
    // was lost): its components were never locked, so it must not be sold.
    const a2Before = await stockOf('TEST-PKG-SL-A2');
    const b2Before = await stockOf('TEST-PKG-SL-B2');
    for (const hint of [undefined, null, 'standard']) {
      await assert.rejects(
        () => lockCartProducts(connection, [{ id: 'TEST-PKG-SL-P2', type: hint as any }]),
        (e: any) => {
          assert.equal(e.productUnavailable, true, 'flagged for the 409');
          assert.equal(
            e.message,
            'Checkout Bundle changed since it was added to the cart. Remove it and scan it again.',
          );
          return true;
        },
      );
    }
    assert.equal(await stockOf('TEST-PKG-SL-A2'), a2Before, 'no stock moved on A2');
    assert.equal(await stockOf('TEST-PKG-SL-B2'), b2Before, 'no stock moved on B2');

    // --- an empty-recipe package is refused with a clean 409 ---------------
    await insProduct('TEST-PKG-SL-EMPTY', 'Empty Basket', 'package', 0, null);
    await insUnit('TEST-PKG-SL-U-EMPTY', 'TEST-PKG-SL-EMPTY', 'Piece', 1, 1);
    await assert.rejects(
      () => lockCartProducts(connection, [{ id: 'TEST-PKG-SL-EMPTY', type: 'package' }]),
      (e: any) => {
        assert.equal(e.productUnavailable, true, 'an empty recipe is a 409, not a generic 500');
        assert.equal(e.message, 'Empty Basket has no contents set up and cannot be sold.');
        return true;
      },
    );

    // --- whole packages only: a fractional package line is refused --------
    // Returns restore whole packages, so 1.5 of a bundle could never be
    // returned cleanly. Checkout refuses it with the other package 409s...
    const a2BeforeFrac = await stockOf('TEST-PKG-SL-A2');
    await assert.rejects(
      () => lockCartProducts(connection, [{ id: 'TEST-PKG-SL-P2', type: 'package', quantity: 1.5 }]),
      (e: any) => {
        assert.equal(e.productUnavailable, true, 'flagged for the 409');
        assert.equal(e.message, 'Checkout Bundle can only be sold in whole packages.');
        return true;
      },
    );
    // ...a whole quantity still locks fine...
    await lockCartProducts(connection, [{ id: 'TEST-PKG-SL-P2', type: 'package', quantity: 2 }]);
    // ...and processSaleLeg refuses it as a backstop for any other caller.
    const saleIdFrac = 'TEST-PKG-SL-SALE-FRAC';
    await insSale(saleIdFrac);
    await assert.rejects(
      () => processSaleLeg(connection, {
        item: { id: 'TEST-PKG-SL-P2', name: 'Checkout Bundle', quantity: 1.5, price: 100 },
        saleId: saleIdFrac,
        itemIndex: 0,
        oversellBlock: true,
      }),
      /Checkout Bundle can only be sold in whole packages\./,
    );
    assert.equal(await stockOf('TEST-PKG-SL-A2'), a2BeforeFrac, 'no stock moved on a refused fractional line');

    // --- fail closed on a recipe row that draws nothing ---------------------
    // A stored quantity that rounded to 0 (or any corrupt row) must never sell
    // a package while deducting nothing for that component.
    const saleIdZero = 'TEST-PKG-SL-SALE-ZERO';
    await insSale(saleIdZero);
    const zeroRecipe = new Map(locked.packageComponents);
    zeroRecipe.set(
      'TEST-PKG-SL-P2',
      locked.packageComponents.get('TEST-PKG-SL-P2')!.map((c, i) => (i === 1 ? { ...c, quantity: 0 } : c)),
    );
    await assert.rejects(
      () => processSaleLeg(connection, {
        item: { id: 'TEST-PKG-SL-P2', name: 'Checkout Bundle', quantity: 1, price: 100 },
        saleId: saleIdZero,
        itemIndex: 0,
        oversellBlock: true,
        prefetched: { packageComponents: zeroRecipe },
      }),
      /Pkg Calamansi.*draws no stock/,
    );
    assert.equal(await stockOf('TEST-PKG-SL-A2'), a2BeforeFrac, 'no component was deducted before the refusal');

    // =======================================================================
    // Wrapped (assembled) package stock sells FIRST; only the remainder is
    // assembled at the counter from components. Ids: TEST-PKGWRAP-.
    // =======================================================================
    const insWrappedBatch = (id: string, productId: string, qty: number, unitCost: number) =>
      connection.query(
        `INSERT INTO inventory_batches (id, product_id, received_date, quantity_in, quantity_remaining, unit_cost, selling_price, source_type, created_at, updated_at)
         VALUES (?, ?, CURDATE(), ?, ?, ?, 1, 'adjustment', NOW(), NOW())`,
        [id, productId, qty, qty, unitCost],
      );
    /**
     * A package `TEST-PKGWRAP-<key>` = A ×1 piece (cost 40) + B ×1 case of 12
     * (cost 2.5/piece), i.e. 70 per package from components, with `wrapped`
     * own stock covered by a wrapped batch of `batchQty` at `batchCost`.
     */
    const seedWrapped = async (
      key: string,
      o: {
        wrapped: number; batchQty?: number; batchCost?: number;
        aAvailability?: string | null; ownAvailability?: string | null; recipe?: boolean;
      },
    ) => {
      const P = `TEST-PKGWRAP-${key}`;
      const A = `TEST-PKGWRAP-${key}-A`;
      const B = `TEST-PKGWRAP-${key}-B`;
      await insProduct(P, `Wrap ${key}`, 'package', o.wrapped, null, o.ownAvailability ?? null);
      await insUnit(`${P}-U`, P, 'Piece', 1, 1);
      if ((o.batchQty ?? o.wrapped) > 0) {
        await insWrappedBatch(`${P}-WB`, P, o.batchQty ?? o.wrapped, o.batchCost ?? 70);
      }
      if (o.recipe !== false) {
        await insProduct(A, `Wrap ${key} Spaghetti`, 'standard', 10, 40, o.aAvailability ?? null);
        await insUnit(`${A}-U`, A, 'Piece', 1, 1);
        await insBatch(`${A}-BATCH`, A, 10, 40);
        await insProduct(B, `Wrap ${key} Sauce`, 'standard', 48, 2.5);
        await insUnit(`${B}-U`, B, 'Piece', 1, 1);
        await insUnit(`${B}-UCASE`, B, 'Case', 12, 0);
        await insBatch(`${B}-BATCH`, B, 48, 2.5);
        await insRecipe(`${P}-R1`, P, A, `${A}-U`, 1, 1);
        await insRecipe(`${P}-R2`, P, B, `${B}-UCASE`, 1, 2);
      }
      return { P, A, B, name: `Wrap ${key}` };
    };
    /** Sells one line through the real checkout path: lock + prefetch + leg. */
    const checkoutLine = async (P: string, name: string, qty: number, saleId: string, oversellBlock = true) => {
      await insSale(saleId);
      const lockedW = await lockCartProducts(connection, [{ id: P, type: 'package', quantity: qty }]);
      return processSaleLeg(connection, {
        item: { id: P, name, quantity: qty, price: 999 },
        saleId, itemIndex: 0, oversellBlock,
        prefetched: { products: lockedW.products, baseUnits: lockedW.baseUnits, packageComponents: lockedW.packageComponents },
      });
    };
    const snapshotsOf = async (itemId: string) => {
      const [rows]: any = await connection.query(
        `SELECT id, component_product_id, component_product_name, selling_unit_id, selling_unit_name,
                selling_unit_factor, quantity_base, cost_at_sale, batch_source
           FROM sale_item_package_components WHERE sale_item_id = ? ORDER BY id`,
        [itemId],
      );
      return rows as any[];
    };
    const lineCost = async (itemId: string) => {
      const [rows]: any = await connection.query('SELECT cost_at_sale FROM sale_items WHERE id = ?', [itemId]);
      return rows[0].cost_at_sale;
    };

    // --- sell 2 of wrapped 3: all from the package's own stock -------------
    {
      const w = await seedWrapped('ALL', { wrapped: 3 });
      const sale = 'TEST-PKGWRAP-SALE-ALL';
      const r2 = await checkoutLine(w.P, w.name, 2, sale);
      assert.equal(await stockOf(w.P), 1, 'wrapped: 3 - 2');
      assert.equal(await stockOf(w.A), 10, 'A untouched when wrapped stock covers the line');
      assert.equal(await stockOf(w.B), 48, 'B untouched when wrapped stock covers the line');
      const snaps = await snapshotsOf(r2.itemId);
      assert.equal(snaps.length, 1, `only the own-part snapshot row, got ${snaps.length}`);
      const c0 = snaps[0];
      assert.equal(c0.id, `${r2.itemId}-C0`);
      assert.equal(c0.component_product_id, w.P, "the own part names the package itself");
      assert.equal(c0.component_product_name, w.name);
      assert.equal(c0.selling_unit_id, `${w.P}-U`, "the package's base unit");
      assert.equal(c0.selling_unit_name, 'Piece');
      assert.ok(near(c0.selling_unit_factor, 1));
      assert.ok(near(c0.quantity_base, 2));
      assert.ok(near(c0.cost_at_sale, 140), `own part line total 2×70 = 140, got ${c0.cost_at_sale}`);
      assert.equal(JSON.parse(c0.batch_source)[0].batchId, `${w.P}-WB`, 'own part records its FIFO split');
      assert.ok(near(await lineCost(r2.itemId), 70), 'cost_at_sale per unit 70');
      assert.ok(near(r2.costAtSale, 70));
      const [mv]: any = await connection.query(
        `SELECT product_id, quantity_change, notes FROM stock_movements WHERE reference_id = ? AND movement_type = 'sale'`,
        [sale],
      );
      assert.equal(mv.length, 1, 'one sale movement: the package');
      assert.equal(mv[0].product_id, w.P);
      assert.ok(near(mv[0].quantity_change, -2));
      assert.equal(mv[0].notes, `POS Sale: ${sale} (wrapped Package: ${w.name})`);
      const [wb]: any = await connection.query('SELECT quantity_remaining FROM inventory_batches WHERE id = ?', [`${w.P}-WB`]);
      assert.ok(near(wb[0].quantity_remaining, 1), 'the wrapped batch is drawn down FIFO');
    }

    // --- sell 5 of wrapped 3: 3 wrapped + 2 counter-assembled --------------
    {
      const w = await seedWrapped('SPLIT', { wrapped: 3 });
      const r5 = await checkoutLine(w.P, w.name, 5, 'TEST-PKGWRAP-SALE-SPLIT');
      assert.equal(await stockOf(w.P), 0, 'wrapped: 3 - 3');
      assert.equal(await stockOf(w.A), 8, 'A: 10 - 2×1');
      assert.equal(await stockOf(w.B), 24, 'B: 48 - 2×12');
      const snaps = await snapshotsOf(r5.itemId);
      assert.deepEqual(snaps.map((s) => s.id), [`${r5.itemId}-C0`, `${r5.itemId}-C1`, `${r5.itemId}-C2`]);
      assert.equal(snaps[0].component_product_id, w.P);
      assert.ok(near(snaps[0].quantity_base, 3));
      assert.ok(near(snaps[0].cost_at_sale, 210));
      assert.equal(snaps[1].component_product_id, w.A);
      assert.ok(near(snaps[1].quantity_base, 2));
      assert.ok(near(snaps[1].cost_at_sale, 80));
      assert.equal(snaps[2].component_product_id, w.B);
      assert.ok(near(snaps[2].quantity_base, 24));
      assert.ok(near(snaps[2].cost_at_sale, 60));
      assert.ok(near(await lineCost(r5.itemId), (3 * 70 + 2 * 70) / 5), 'line cost averages both parts');
    }

    // --- wrapped stock 0 (or negative): today's behaviour, no C0 row -------
    {
      const w = await seedWrapped('NEG', { wrapped: -2, batchQty: 0 });
      const rn = await checkoutLine(w.P, w.name, 1, 'TEST-PKGWRAP-SALE-NEG');
      assert.equal(await stockOf(w.P), -2, 'a negative wrapped figure is not touched');
      assert.equal(await stockOf(w.A), 9);
      const snaps = await snapshotsOf(rn.itemId);
      assert.deepEqual(snaps.map((s) => s.component_product_id), [w.A, w.B], 'components only, no C0');
    }

    // --- wrapped batch cost unknown (0, 'adjustment') -> line cost NULL ----
    {
      const w = await seedWrapped('UNK', { wrapped: 2, batchCost: 0 });
      const ru = await checkoutLine(w.P, w.name, 1, 'TEST-PKGWRAP-SALE-UNK');
      assert.equal(ru.costAtSale, null, 'unknown wrapped cost -> unknown line cost');
      assert.equal(await lineCost(ru.itemId), null, 'stored NULL, never 0');
      const snaps = await snapshotsOf(ru.itemId);
      assert.equal(snaps.length, 1);
      assert.equal(snaps[0].cost_at_sale, null, 'own-part snapshot NULL, never 0');
    }

    // --- guard: a component Unavailable blocks only the counter part -------
    {
      const w = await seedWrapped('BLK', { wrapped: 3, aAvailability: 'Unavailable' });
      await lockCartProducts(connection, [{ id: w.P, type: 'package', quantity: 2 }]);
      await lockCartProducts(connection, [{ id: w.P, type: 'package', quantity: 3 }]);
      await assert.rejects(
        () => lockCartProducts(connection, [{ id: w.P, type: 'package', quantity: 4 }]),
        (e: any) => {
          assert.equal(e.productUnavailable, true);
          assert.ok(String(e.message).includes(`Wrap BLK Spaghetti`), `names the component: ${e.message}`);
          return true;
        },
      );
      // Two lines of the same package are judged on their combined quantity.
      await assert.rejects(
        () => lockCartProducts(connection, [
          { id: w.P, type: 'package', quantity: 2 },
          { id: w.P, type: 'package', quantity: 2 },
        ]),
        (e: any) => e.productUnavailable === true && String(e.message).includes('Wrap BLK Spaghetti'),
      );
      // processSaleLeg (the backstop) sells the wrapped part too.
      const rb = await checkoutLine(w.P, w.name, 2, 'TEST-PKGWRAP-SALE-BLK');
      assert.equal(await stockOf(w.P), 1);
      assert.equal(await stockOf(w.A), 10, 'the unavailable component is not touched');
      // ...but refuses a line that needs the counter part.
      await insSale('TEST-PKGWRAP-SALE-BLK2');
      await assert.rejects(
        () => processSaleLeg(connection, {
          item: { id: w.P, name: w.name, quantity: 2, price: 999 },
          saleId: 'TEST-PKGWRAP-SALE-BLK2', itemIndex: 0, oversellBlock: true,
        }),
        (e: any) => e.productUnavailable === true && String(e.message).includes('Wrap BLK Spaghetti'),
      );
      assert.ok(rb.isPackageItem);

      const own = await seedWrapped('OWN', { wrapped: 3, ownAvailability: 'Unavailable' });
      await assert.rejects(
        () => lockCartProducts(connection, [{ id: own.P, type: 'package', quantity: 1 }]),
        (e: any) => e.productUnavailable === true && String(e.message).includes('Wrap OWN'),
      );
    }

    // --- empty recipe + wrapped 5: 5 sells, 6 is refused --------------------
    {
      const w = await seedWrapped('EMPTY', { wrapped: 5, recipe: false });
      await assert.rejects(
        () => lockCartProducts(connection, [{ id: w.P, type: 'package', quantity: 6 }]),
        (e: any) => {
          assert.equal(e.productUnavailable, true);
          assert.equal(e.message, 'Wrap EMPTY has no contents set up and cannot be sold.');
          return true;
        },
      );
      const re = await checkoutLine(w.P, w.name, 5, 'TEST-PKGWRAP-SALE-EMPTY');
      assert.equal(await stockOf(w.P), 0);
      assert.equal((await snapshotsOf(re.itemId)).length, 1, 'own part only');
      await insSale('TEST-PKGWRAP-SALE-EMPTY2');
      await assert.rejects(
        () => processSaleLeg(connection, {
          item: { id: w.P, name: w.name, quantity: 1, price: 999 },
          saleId: 'TEST-PKGWRAP-SALE-EMPTY2', itemIndex: 0, oversellBlock: true,
        }),
        /Wrap EMPTY has no components/,
      );
    }

    // --- oversell-blocked: wrapped batch exhausted mid-line ----------------
    {
      const w = await seedWrapped('EXH', { wrapped: 3, batchQty: 1 });
      await assert.rejects(
        () => checkoutLine(w.P, w.name, 2, 'TEST-PKGWRAP-SALE-EXH'),
        (e: any) => {
          assert.ok(String(e.message).startsWith('Batch stock exhausted'), `keeps the prefix: ${e.message}`);
          assert.ok(String(e.message).includes('Wrap EXH'), `names the package: ${e.message}`);
          return true;
        },
      );
    }

    // --- same package on two lines: the second line sees the first's deduction
    {
      const w = await seedWrapped('TWO', { wrapped: 3 });
      const sale = 'TEST-PKGWRAP-SALE-TWO';
      await insSale(sale);
      const cartTwo = [
        { id: w.P, name: w.name, quantity: 2, price: 999, type: 'package' },
        { id: w.P, name: w.name, quantity: 2, price: 999, type: 'package' },
      ];
      const lockedTwo = await lockCartProducts(connection, cartTwo);
      for (let i = 0; i < cartTwo.length; i++) {
        await processSaleLeg(connection, {
          item: cartTwo[i], saleId: sale, itemIndex: i, oversellBlock: true,
          prefetched: { products: lockedTwo.products, baseUnits: lockedTwo.baseUnits, packageComponents: lockedTwo.packageComponents },
        });
      }
      assert.equal(await stockOf(w.P), 0, 'wrapped 3: 2 on line 1, 1 on line 2 — never negative');
      assert.equal(await stockOf(w.A), 9, 'line 2 counter-assembles exactly 1');
    }

    throw new Error('__TEST_ROLLBACK__');
  }).catch((e: any) => {
    if (e.message !== '__TEST_ROLLBACK__') throw e;
  });

  console.log('✓ process-sale-leg-package');
})().catch((e) => {
  console.error('Test failed:', e);
  process.exit(1);
});
