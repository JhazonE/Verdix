'use server';

import { query } from '@/lib/mysql';
import { recordAdjustmentMovement } from '@/lib/stock-movements';
import type { StockAdjustment } from '@/lib/types';
import { toSafeNumber } from '@/lib/utils';

export async function getStockAdjustments(limit?: number, offset?: number) {
  try {
    // 1. Fetch completed adjustments
    let adjSql = `
      SELECT
        sa.*,
        'Completed' as status,
        p.name as product_name,
        p.category,
        p.brand
      FROM stock_adjustments sa
      LEFT JOIN products p ON sa.product_id = p.id
    `;
    const params: any[] = [];
    const completedAdjustments = await query(adjSql);

    // 2. Fetch pending adjustments from approval queue
    let queueSql = `
      SELECT
        aq.*,
        p.name as product_name,
        p.category,
        p.brand
      FROM approval_queue aq
      LEFT JOIN products p ON JSON_UNQUOTE(JSON_EXTRACT(aq.transaction_data, '$.productId')) = p.id
      WHERE aq.transaction_type = 'STOCK_ADJUSTMENT' AND aq.status = 'Pending'
    `;
    const pendingQueue = await query(queueSql);

    // 3. Combine and sort
    const mappedCompleted = (completedAdjustments || []).map((adj: any) => ({
      id: adj.id,
      productId: adj.product_id,
      productName: adj.product_name,
      quantity: toSafeNumber(adj.quantity),
      reason: adj.reason,
      date: adj.created_at,
      newStock: toSafeNumber(adj.new_stock),
      status: 'Completed',
      // Carried through so the row's reprint can cover the whole batch it
      // belonged to instead of just this line.
      batchId: adj.batch_id || null,
      product: adj.product_name ? {
        id: adj.product_id,
        name: adj.product_name,
        category: adj.category,
        brand: adj.brand
      } : undefined
    }));

    const mappedPending = (pendingQueue || []).map((item: any) => {
      const txData = typeof item.transaction_data === 'string' ? JSON.parse(item.transaction_data) : item.transaction_data;
      return {
        id: item.id,
        productId: txData.productId,
        productName: item.product_name || 'Unknown Product',
        quantity: toSafeNumber(txData.quantity),
        reason: txData.reason,
        date: item.created_at,
        newStock: 0, // Not finalized yet
        status: 'Pending',
        product: item.product_name ? {
            id: txData.productId,
            name: item.product_name,
            category: item.category,
            brand: item.brand
        } : undefined
      };
    });

    const allAdjustments = [...mappedPending, ...mappedCompleted].sort((a, b) => 
        new Date(b.date).getTime() - new Date(a.date).getTime()
    );

    if (limit !== undefined && offset !== undefined) {
      return allAdjustments.slice(offset, offset + limit) as StockAdjustment[];
    }

    return allAdjustments as StockAdjustment[];
  } catch (error) {
    console.error('Error fetching stock adjustments:', error);
    return [];
  }
}

export async function getStockAdjustmentsCount() {
  try {
    const sql = `SELECT COUNT(*) as count FROM stock_adjustments`;
    const result = await query(sql);
    return result[0].count;
  } catch (error) {
    console.error('Error fetching stock adjustments count:', error);
    return 0;
  }
}

export async function createStockAdjustment(productId: string, quantity: number, reason: string, newStock: number) {
  try {
    const adjustmentId = `adj_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

    const sql = `
      INSERT INTO stock_adjustments (id, product_id, quantity, reason, new_stock)
      VALUES (?, ?, ?, ?, ?)
    `;

    await query(sql, [adjustmentId, productId, quantity, reason, newStock]);

    // Get product name for recording movement
    const getProductSql = `SELECT name FROM products WHERE id = ?`;
    const productResult = await query(getProductSql, [productId]);
    const productName = productResult[0]?.name || 'Unknown Product';

    // Record the adjustment in stock movements
    await recordAdjustmentMovement(adjustmentId, productId, productName, quantity, reason);

    return { success: true, adjustmentId };
  } catch (error) {
    console.error('Error creating stock adjustment:', error);
    return { success: false, error: 'Failed to create stock adjustment' };
  }
}

export async function getStockAdjustmentsByProduct(productId: string, limit?: number) {
  try {
    let sql = `
      SELECT
        sa.*,
        p.name as product_name
      FROM stock_adjustments sa
      LEFT JOIN products p ON sa.product_id = p.id
      WHERE sa.product_id = ?
      ORDER BY sa.created_at DESC
    `;

    const params: any[] = [productId];

    if (limit !== undefined) {
      sql += ` LIMIT ?`;
      params.push(limit);
    }

    const adjustments = await query(sql, params);

    return adjustments.map((adj: any) => ({
      id: adj.id,
      productId: adj.product_id,
      productName: adj.product_name,
      quantity: toSafeNumber(adj.quantity),
      reason: adj.reason,
      date: adj.created_at,
      newStock: toSafeNumber(adj.new_stock),
      product: adj.product_name ? {
        id: adj.product_id,
        name: adj.product_name
      } : undefined
    })) as StockAdjustment[];
  } catch (error) {
    console.error('Error fetching stock adjustments by product:', error);
    return [];
  }
}

export async function migrateAdjustmentsToMovements() {
  try {
    // Get all stock adjustments that don't have corresponding movements
    const sql = `
      SELECT sa.*, p.name as product_name
      FROM stock_adjustments sa
      LEFT JOIN products p ON sa.product_id = p.id
      LEFT JOIN stock_movements sm ON sa.id = sm.reference_id AND sm.reference_type = 'adjustment'
      WHERE sm.id IS NULL
    `;

    const adjustments = await query(sql);

    let migratedCount = 0;

    for (const adj of adjustments) {
      try {
        // Calculate previous stock: new_stock - quantity
        const previousStock = adj.new_stock - adj.quantity;

        await recordAdjustmentMovement(
          adj.id,
          adj.product_id,
          adj.product_name || 'Unknown Product',
          adj.quantity,
          adj.reason
        );

        migratedCount++;
      } catch (error) {
        console.error(`Failed to migrate adjustment ${adj.id}:`, error);
      }
    }

    return { success: true, migratedCount };
  } catch (error) {
    console.error('Error migrating adjustments to movements:', error);
    return { success: false, error: 'Failed to migrate adjustments' };
  }
}

import { checkApprovalRequired, submitToApprovalQueue } from '@/lib/approvals';
import { withTransaction } from '@/lib/mysql';
import { updateStockAndRecordMovement } from '@/lib/stock-movements';
import { assertWholePackageQuantities, packageIncreaseUnitCost } from '@/lib/package-components-db';
import { isPackageRefusal } from '@/lib/package-components';

/**
 * Single-product adjustment metadata. These columns exist on
 * `stock_adjustments` (migration 073) and are read back by the View Details
 * dialog and the printed slip, but this path never wrote them, so every
 * adjustment raised from the Adjust Stock dialog showed "Not specified" for
 * its reference. `referenceNo` is generated by the caller from
 * `/api/inventory/adjust/next-reference`, the same suggestion the Bulk
 * Adjustment screen uses, and is an operational convenience — NOT a BIR
 * sequential document number.
 */
export interface AdjustStockMeta {
  referenceNo?: string | null;
  warehouseId?: string | null;
  supplierId?: string | null;
  note?: string | null;
}

/**
 * `unitCost` is what the stock being ADDED cost per base unit. Null/undefined
 * means no cost was captured and the batch is costed at `products.cost`, which
 * is how every caller behaved before the Bulk Adjustment screen started
 * collecting it. It is ignored for a removal, which deducts FIFO from existing
 * batches at their own cost.
 */
export async function adjustStock(productId: string, quantity: number, reason: string, userId: string = 'system', isInternalFinalization: boolean = false, expirationDate?: string | null, unitCost?: number | null, meta?: AdjustStockMeta) {
  try {
    // A package's stock is its assembled (wrapped) packages, counted whole. A
    // fraction is refused before it can be queued for approval.
    await assertWholePackageQuantities([{ productId, quantity }]);

    // 1. Check if multi-level approval is required
    const isApprovalRequired = !isInternalFinalization && await checkApprovalRequired('STOCK_ADJUSTMENT');
    
    if (isApprovalRequired) {
      // Get product info for enrichment
      const productInfoRes: any = await query(`
        SELECT p.name, p.stock, su.barcode as base_unit_barcode, p.barcode, w.name as warehouse_name, s.name as shelf_name
        FROM products p
        LEFT JOIN product_selling_units su ON su.product_id = p.id AND su.is_base = 1
        LEFT JOIN warehouses w ON p.warehouse_id = w.id
        LEFT JOIN shelf_locations s ON p.shelf_location_id = s.id
        WHERE p.id = ?
      `, [productId]);
      const productInfo = productInfoRes[0] || { name: 'Unknown', stock: 0, base_unit_barcode: '', barcode: '', warehouse_name: null, shelf_name: null };

      // Submit to approval queue instead of executing
      console.log('Stock adjustment submitted for approval:', { productId, quantity, reason });
      const { queueId, pendingApproval } = await submitToApprovalQueue('STOCK_ADJUSTMENT', {
        productId,
        quantity,
        reason,
        productName: productInfo.name,
        productBarcode: productInfo.base_unit_barcode || productInfo.barcode,
        warehouseName: productInfo.warehouse_name,
        shelfName: productInfo.shelf_name,
        currentStock: parseInt(productInfo.stock || 0),
        expirationDate: expirationDate || null,
        unitCost: unitCost ?? null,
        // Carried through the queue so an approved adjustment is filed with the
        // same reference the operator saw when they raised it. Without this the
        // reference would be lost the moment approvals were switched on.
        referenceNo: meta?.referenceNo || null,
        warehouseId: meta?.warehouseId || null,
        supplierId: meta?.supplierId || null,
        note: meta?.note || null
      }, userId);
      
      if (pendingApproval) {
        return { success: true, pendingApproval: true, queueId };
      }
      // If not pending (all steps auto-skipped), fall through to immediate execution
    }

    // Get current stock and product info
    const productResult = await query('SELECT stock, name, parent_id, warehouse_id, type FROM products WHERE id = ?', [productId]);

    if (productResult.length === 0) {
      return { success: false, error: 'Product not found' };
    }

    const currentStock = parseInt(productResult[0].stock);
    const productName = productResult[0].name;
    const parentId = productResult[0].parent_id;

    // Guard before arithmetic: a NaN quantity makes newStock NaN, and `NaN < 0`
    // is false, so it would sail past the negative-stock check and be written
    // straight into products.stock.
    if (!Number.isFinite(quantity)) {
      return { success: false, error: 'Invalid adjustment quantity' };
    }

    const newStock = currentStock + quantity;

    // Validate new stock is not negative
    if (newStock < 0) {
      return { success: false, error: 'Stock cannot go below zero' };
    }

    // Create stock adjustment record ID (used as the reference for movements)
    const adjustmentId = `adj_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

    // Create stock adjustment record for the main product (before we update stock)
    // `adj_type` is derived from the sign rather than passed in: this path has
    // no transfer variant, so a signed quantity is the only direction there is,
    // and it has to be stored because the View Details dialog defaults a NULL
    // to 'add' and would mislabel every removal.
    const createAdjustmentSql = `
      INSERT INTO stock_adjustments
        (id, product_id, quantity, reason, new_stock, unit_cost,
         reference_no, warehouse_id, supplier_id, note, adj_type)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
    // Normalized the same way the bulk route does: blank/negative/non-finite is
    // "not captured" (NULL), while 0 is a real cost and is kept.
    const normalizedUnitCost =
      unitCost === null || unitCost === undefined
        || !Number.isFinite(Number(unitCost)) || Number(unitCost) < 0
        ? null
        : Number(unitCost);
    // A single-product adjustment always happens in the warehouse that product
    // belongs to, so the column is filled from the product rather than left
    // NULL — a NULL renders as "All warehouses" in the details dialog, which
    // was wrong for every row this path has ever written.
    const resolvedWarehouseId = meta?.warehouseId || productResult[0].warehouse_id || null;

    await query(createAdjustmentSql, [
      adjustmentId,
      productId,
      quantity,
      reason,
      newStock,
      normalizedUnitCost,
      meta?.referenceNo || null,
      resolvedWarehouseId,
      meta?.supplierId || null,
      meta?.note || null,
      quantity < 0 ? 'remove' : 'add',
    ]);

    // The adjustment applies to this product's own stock figure, which is already
    // in base units. One product, one stock figure — nothing cascades to another
    // product, so the expiry simply belongs to the batch created for the product
    // that was actually adjusted. Still wrapped in a transaction so the stock
    // update, its movement row and its batch commit together.
    const result = await withTransaction(async (connection) => {
      if (quantity !== 0) {
        // A package increase with no typed cost is batched at its live
        // component cost sum, not at its NULL products.cost (= 0, "unknown").
        const batchCost = quantity > 0
          ? await packageIncreaseUnitCost(
              { id: productId, type: productResult[0].type }, quantity, normalizedUnitCost, connection,
            )
          : null;
        await updateStockAndRecordMovement(
          productId,
          quantity,
          'adjustment',
          adjustmentId,
          'adjustment',
          reason,
          connection,
          quantity > 0 ? expirationDate : null,
          batchCost
        );
      }
      return { success: true, adjustmentId, newStock };
    });

    return result;
  } catch (error) {
    console.error('Error adjusting stock:', error);
    if (isPackageRefusal(error)) return { success: false, error: (error as Error).message };
    return { success: false, error: 'Failed to adjust stock' };
  }
}

