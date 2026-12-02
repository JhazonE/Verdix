import { NextRequest, NextResponse } from 'next/server';
import { withTransaction, query } from '@/lib/mysql';
import { checkApprovalRequired, submitToApprovalQueue } from '@/lib/approvals';
import { updateStockAndRecordMovement } from '@/lib/stock-movements';
import { MySqlInventoryTransferRepository } from '@/src/infrastructure/repositories/MySqlInventoryTransferRepository';
import { TransferStockService } from '@/src/infrastructure/services/TransferStockService';
import { TransferStockUseCase } from '@/src/core/inventory/application/TransferStockUseCase';
import { toLocalDateTime } from '@/lib/fiscal-utils';
import { assertNoPackages, assertWholePackageQuantities, packageIncreaseUnitCost } from '@/lib/package-components-db';
import { PACKAGE_STOCK_REFUSAL, isPackageRefusal } from '@/lib/package-components';

/**
 * Bulk Stock Adjustment API
 * Handles adjusting stock for multiple products in a single operation.
 * Supports multi-level approval and family stock synchronization.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { 
      adjustments, 
      notes: batchNotes, 
      userId = 'system',
      warehouseId,
      targetWarehouseId,
      referenceNo,
      supplierId,
      adjustmentType = 'add'
    } = body;

    if (!adjustments || !Array.isArray(adjustments) || adjustments.length === 0) {
      return NextResponse.json({ success: false, error: 'No adjustments provided' }, { status: 400 });
    }

    // Refused up front, before any approval-queue entry, transfer or adjustment
    // row is written.
    if (adjustmentType === 'transfer') {
      // A package cannot be transferred between warehouses (its wrapped stock
      // is per warehouse and no transfer path moves it).
      await assertNoPackages(
        adjustments.flatMap((adj: any) => [adj.productId, adj.targetProductId]).filter(Boolean),
        PACKAGE_STOCK_REFUSAL,
      );
    } else {
      // Adding to or removing from a package adjusts its wrapped stock, which
      // counts whole packages. A fraction is refused; the lookup only runs when
      // some line actually carries one.
      await assertWholePackageQuantities(
        adjustments.map((adj: any) => ({ productId: adj.productId, quantity: Number(adj.quantity) })),
      );
    }

    const results: any[] = [];
    const queuedItems: any[] = [];

    // One id for the whole press of Apply Adjustments, generated once OUTSIDE
    // the per-item loop. The per-row `adj_bulk_...` ids cannot serve as a batch
    // key — their timestamp advances and their suffix is random — so this is
    // what lets the slip be reprinted as the transaction it actually was.
    const batchId = `adj_batch_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    // Monotonic per-row suffix for adjustment ids; see where it is consumed.
    let insertSeq = 0;

    // Transfers use exactly the same path as the Transfer board (TransferStockUseCase):
    // it creates the product in the target warehouse when missing, records the
    // transfer, and writes stock movements for both sides.
    if (adjustmentType === 'transfer') {
      if (!warehouseId || !targetWarehouseId) {
        return NextResponse.json(
          { success: false, error: 'Source and destination warehouses are required for a transfer' },
          { status: 400 }
        );
      }
      if (warehouseId === targetWarehouseId) {
        return NextResponse.json(
          { success: false, error: 'Source and destination warehouses must be different' },
          { status: 400 }
        );
      }

      const isApprovalRequired = await checkApprovalRequired('STOCK_TRANSFER');
      const [srcRows, dstRows]: any = await Promise.all([
        query('SELECT name FROM warehouses WHERE id = ?', [warehouseId]),
        query('SELECT name FROM warehouses WHERE id = ?', [targetWarehouseId]),
      ]);
      const transferNotes = batchNotes || 'Bulk Transfer';
      // Local time, not UTC: the column is a timezone-less DATETIME, so an ISO
      // string would file every transfer hours early. See toLocalDateTime.
      const transferDate = toLocalDateTime();
      const immediateItems: any[] = [];

      for (const adj of adjustments) {
        const qty = Math.abs(Number(adj.quantity));
        if (!adj.productId || !Number.isFinite(qty)) {
          throw new Error(`Invalid adjustment details for product ${adj.productId}`);
        }
        if (qty === 0) continue;

        const prodRows: any = await query(
          `SELECT p.stock, p.name, p.barcode, p.unit_of_measure, su.barcode AS base_unit_barcode
           FROM products p
           LEFT JOIN product_selling_units su ON su.product_id = p.id AND su.is_base = 1
           WHERE p.id = ?`,
          [adj.productId]
        );
        const product = prodRows[0];
        if (!product) throw new Error(`Product not found: ${adj.productId}`);
        if (Number(product.stock) - qty < 0) {
          throw new Error(`Transfer would result in negative stock for ${product.name} at source`);
        }

        const item = {
          productId: adj.productId,
          productName: product.name,
          quantity: qty,
          unitOfMeasure: product.unit_of_measure,
        };

        if (isApprovalRequired) {
          const { queueId, pendingApproval } = await submitToApprovalQueue(
            'STOCK_TRANSFER',
            {
              productId: adj.productId,
              productName: product.name,
              productBarcode: product.base_unit_barcode || product.barcode || '',
              quantity: qty,
              unitOfMeasure: product.unit_of_measure,
              sourceWarehouseId: warehouseId,
              targetWarehouseId,
              fromWarehouseName: srcRows[0]?.name || 'Unknown Warehouse',
              toWarehouseName: dstRows[0]?.name || 'Unknown Warehouse',
              transferDate,
              reference: referenceNo,
              notes: adj.reason || transferNotes,
              adjustmentType,
            },
            userId
          );
          if (pendingApproval) {
            queuedItems.push({ productId: adj.productId, productName: product.name, queueId, type: 'STOCK_TRANSFER' });
            continue;
          }
        }
        immediateItems.push(item);
      }

      if (immediateItems.length > 0) {
        const transferId = await new TransferStockUseCase(
          new MySqlInventoryTransferRepository(),
          new TransferStockService()
        ).execute({
          sourceWarehouseId: warehouseId,
          targetWarehouseId,
          transferDate,
          reference: referenceNo,
          notes: transferNotes,
          items: immediateItems,
        });
        for (const it of immediateItems) {
          results.push({ productId: it.productId, productName: it.productName, transferId });
        }
      }

      // Transfers are already grouped properly by inventory_transfers /
      // inventory_transfer_items, so they need no batch_id — the transferId IS
      // the batch key, and it is what a reprint looks the slip up by.
      return NextResponse.json({
        success: true,
        processed: results.length,
        queued: queuedItems.length,
        results,
        queuedItems,
        transferId: results[0]?.transferId || null,
        timestamp: new Date().toISOString(),
      });
    }

    // 2. Process each adjustment
    await withTransaction(async (connection) => {
      for (const adj of adjustments) {
        const { productId, quantity, reason, targetProductId: itemTargetProductId, expirationDate } = adj;

        if (!productId || quantity === undefined) {
          throw new Error(`Invalid adjustment details for product ${productId}`);
        }

        // Fractional quantities are valid (stock is DECIMAL(15,4)), but a
        // non-numeric one is not: left unchecked it reached the arithmetic
        // below as NaN and was written to the row as NULL.
        const numericQuantity = Number(quantity);
        if (!Number.isFinite(numericQuantity)) {
          throw new Error(`Invalid adjustment quantity for product ${productId}: ${quantity}`);
        }

        if (numericQuantity === 0) continue;

        // What this line cost per base unit. Absent/blank/negative means the
        // caller captured no cost, and everything downstream falls back to
        // products.cost exactly as it did before the column existed — 0 is NOT
        // that case, it is a real cost and is kept.
        const rawUnitCost = Number(adj.unitCost);
        const unitCost =
          adj.unitCost === null || adj.unitCost === undefined || adj.unitCost === ''
            || !Number.isFinite(rawUnitCost) || rawUnitCost < 0
            ? null
            : rawUnitCost;

        // Fetch product info. sku is still needed below (line ~134) to find the
        // matching product in the target warehouse on a transfer — do not drop
        // it from this SELECT the way the approvalData.productSku display field
        // below it was dropped; base_unit_barcode is for display only.
        const [productResult]: any = await connection.query(
          `SELECT p.stock, p.name, p.sku, p.barcode, p.unit_of_measure, p.type, su.barcode as base_unit_barcode
           FROM products p
           LEFT JOIN product_selling_units su ON su.product_id = p.id AND su.is_base = 1
           WHERE p.id = ?`,
          [productId]
        );

        if (!productResult || productResult.length === 0) {
          throw new Error(`Product not found: ${productId}`);
        }

        const product = productResult[0];
        // Number, not parseInt: products.stock is DECIMAL(15,4) and a product
        // sold by weight legitimately sits at 12.5. Truncating here made the
        // recorded new_stock and the stock_adjustments row disagree with the
        // product's actual stock by the fraction that was thrown away.
        const currentStock = Number(product.stock);
        const finalReason = reason || batchNotes || (adjustmentType === 'transfer' ? 'Bulk Transfer' : 'Bulk Adjustment');

        const isTransfer = adjustmentType === 'transfer';
        const finalQuantity = (adjustmentType === 'remove' || isTransfer) ? -Math.abs(numericQuantity) : Math.abs(numericQuantity);
        const approvalType = isTransfer ? 'STOCK_TRANSFER' : 'STOCK_ADJUSTMENT';
        const isApprovalRequiredForItem = await checkApprovalRequired(approvalType);

        if (isApprovalRequiredForItem) {
          // Resolve warehouse name if warehouseId is provided
          let resolvedWarehouseName: string | null = null;
          if (warehouseId) {
            const [whRow]: any = await connection.query('SELECT name FROM warehouses WHERE id = ?', [warehouseId]);
            resolvedWarehouseName = whRow?.[0]?.name || null;
          }

          // Submit to approval queue with enriched metadata
          const approvalData: any = {
            productId,
            quantity: finalQuantity, // Correctly signed quantity
            reason: finalReason,
            productName: product.name,
            productBarcode: product.base_unit_barcode || product.barcode,
            currentStock: currentStock,
            warehouseId,
            warehouseName: resolvedWarehouseName,
            referenceNo,
            supplierId,
            adjustmentType,
            expirationDate: expirationDate || null,
            // Carried through the queue so an approved line enters stock at the
            // cost the user typed, not at the product's standing cost.
            unitCost
          };

          if (isTransfer) {
            // Match TransferStockRequest structure for compatibility
            approvalData.sourceWarehouseId = warehouseId;
            approvalData.targetWarehouseId = targetWarehouseId;
            approvalData.transferDate = toLocalDateTime();
            approvalData.reference = referenceNo;
            approvalData.notes = finalReason;
            approvalData.items = [{
              productId,
              productName: product.name,
              quantity: Math.abs(numericQuantity), // Transfers use positive quantities for the item list
              unitOfMeasure: product.unit_of_measure
            }];

            // Add warehouse names for better UI in Approval Center
            const [sourceResult, targetResult]: any = await Promise.all([
              connection.query(`SELECT name FROM warehouses WHERE id = ?`, [warehouseId]),
              connection.query(`SELECT name FROM warehouses WHERE id = ?`, [targetWarehouseId])
            ]);
            
            // connection.query returns [rows, fields]
            const sourceRows = sourceResult[0];
            const targetRows = targetResult[0];
            
            approvalData.fromWarehouseName = sourceRows[0]?.name || 'Unknown';
            approvalData.toWarehouseName = targetRows[0]?.name || 'Unknown';
          }

          const { queueId, pendingApproval } = await submitToApprovalQueue(approvalType, approvalData, userId);

          if (pendingApproval) {
            queuedItems.push({ productId, productName: product.name, queueId, type: approvalType });
            continue;
          }
        }

        // Immediate Execution
        const newStock = currentStock + finalQuantity;
        
        if (newStock < 0 && (adjustmentType === 'remove' || isTransfer)) {
          throw new Error(`Adjustment would result in negative stock for ${product.name} at source`);
        }

        // For transfers, we need to find the target product
        let destId = itemTargetProductId;
        if (isTransfer && !destId && targetWarehouseId) {
          const [targetProduct]: any = await connection.query(
            'SELECT id, name FROM products WHERE sku = ? AND warehouse_id = ?',
            [product.sku, targetWarehouseId]
          );
          if (targetProduct && targetProduct.length > 0) {
            destId = targetProduct[0].id;
          } else {
            throw new Error(`Product ${product.name} (SKU: ${product.sku}) not found in target warehouse.`);
          }
        }

        // `id` is the PRIMARY KEY and this loop can insert many rows inside a
        // single millisecond, so Date.now() alone does not separate them and a
        // 5-char random suffix collides measurably on large batches (~1 in 2000
        // runs at 100 items). A duplicate key would abort the whole
        // transaction, losing the entire adjustment — so the row's index in the
        // batch is included, which is unique by construction. (A dedicated
        // counter, not results.length — that only grows on success, so the
        // `continue` paths above would hand two rows the same index.)
        const adjustmentId = `adj_bulk_${Date.now()}_${insertSeq++}_${Math.random().toString(36).slice(2, 10)}`;

        // Create adjustment record with new metadata
        await connection.query(
          `INSERT INTO stock_adjustments
            (id, product_id, quantity, reason, new_stock, warehouse_id, target_warehouse_id, reference_no, supplier_id, note, adj_type, batch_id, unit_cost)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            adjustmentId,
            productId,
            finalQuantity,
            finalReason,
            newStock,
            warehouseId || null,
            targetWarehouseId || null,
            referenceNo || null,
            supplierId || null,
            batchNotes || null,
            adjustmentType,
            batchId,
            unitCost
          ]
        );

        // Handle Transfer Logic (Increase Target Stock)
        if (isTransfer && destId) {
          await connection.query(
            'UPDATE products SET stock = stock + ? WHERE id = ?',
            [Math.abs(numericQuantity), destId]
          );
        }

        // Apply the adjustment to this product's own stock, which is already in
        // base units. One product, one stock figure — nothing cascades to another
        // product any more, so the expiry now simply belongs to the batch created
        // for the product that was actually adjusted.
        const adjustQty = Number(finalQuantity);
        if (!Number.isFinite(adjustQty)) {
          throw new Error(`Invalid adjustment quantity for product ${productId}: ${finalQuantity}`);
        }
        if (adjustQty !== 0) {
          // A typed cost wins; with none, a package increase is batched at its
          // live component cost sum, not its NULL products.cost (= 0, unknown).
          // A non-package (or a decrease) makes no extra query.
          const batchCost = adjustQty > 0
            ? await packageIncreaseUnitCost({ id: productId, type: product.type }, adjustQty, unitCost, connection)
            : null;
          await updateStockAndRecordMovement(
            productId,
            adjustQty,
            'adjustment',
            adjustmentId,
            'adjustment',
            finalReason,
            connection,
            adjustQty > 0 ? expirationDate : null,
            // Only an increase creates a batch to cost; a removal deducts FIFO
            // from the batches already there, at the cost they were received at.
            batchCost
          );
        }

        results.push({ productId, productName: product.name, newStock });
      }
    });

    return NextResponse.json({
      success: true,
      processed: results.length,
      queued: queuedItems.length,
      results,
      queuedItems,
      // Only meaningful when something was actually written: a batch where
      // every item went to the approval queue has no stock_adjustments rows,
      // so there is nothing for this id to find on a reprint.
      batchId: results.length > 0 ? batchId : null,
      timestamp: new Date().toISOString()
    });
  } catch (error: any) {
    console.error('Bulk stock adjustment error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to process bulk adjustment' },
      { status: isPackageRefusal(error) ? 400 : 500 }
    );
  }
}
