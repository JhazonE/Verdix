import { toLocalDateTime } from './fiscal-utils';
import { query, withTransaction } from './mysql';
import { v4 as uuidv4 } from 'uuid';
import { updateStockAndRecordMovement } from './stock-movements';
import { toSafeNumber } from './utils';
import { assertNoPackages } from './package-components-db';
import { PACKAGE_STOCK_REFUSAL } from './package-components';

export async function processBadOrderCreation(body: any, userId: string) {
  try {
    const {
      purchaseOrderId,
      supplierId,
      supplierName,
      reportedBy,
      reportDate,
      status,
      items,
      notes,
      warehouseId,
      warehouseName,
      shelfId,
      shelfName,
      isInternalFinalization = false
    } = body;

    if (!items || items.length === 0) {
      return { success: false, error: 'Missing required fields: items' };
    }

    // A package has no stock to write off. Refused before any row is written;
    // the catch below turns the throw into { success: false, error }.
    await assertNoPackages(
      items.map((item: any) => item.productId).filter(Boolean),
      PACKAGE_STOCK_REFUSAL,
    );

    // Process creation
    return await withTransaction(async (connection) => {
        // Generate bad order ID
        const badOrderId = `bo_${Date.now()}`;

        // Calculate total affected value
        const totalAffectedValue = items.reduce((acc: number, item: any) => {
            return acc + (item.cost * (item.quantity || 0));
        }, 0);

        // Format date for MySQL
        const formattedDate = reportDate 
            ? toLocalDateTime(new Date(reportDate))
            : toLocalDateTime();

        // Insert bad order
        const insertOrderQuery = `
            INSERT INTO bad_orders (
                id, purchase_order_id, supplier_id, supplier_name, reported_by,
                report_date, status, total_affected_value, notes,
                warehouse_id, warehouse_name, shelf_id, shelf_name
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `;

        await connection.query(insertOrderQuery, [
            badOrderId,
            purchaseOrderId || null,
            supplierId || null,
            supplierName || null,
            reportedBy || userId || null,
            formattedDate,
            status || 'Reported',
            totalAffectedValue,
            notes || null,
            warehouseId || null,
            warehouseName || null,
            shelfId || null,
            shelfName || null,
        ]);

        // Insert bad order items
        const insertItemQuery = `
            INSERT INTO bad_order_items (
                id, bad_order_id, product_id, product_name, quantity, cost, reason, description
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `;

        for (const item of items) {
            const itemId = `boi_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

            // Bad-item quantity/cost arrive in the RECEIVE LINE's own unit (e.g. "1 bad
            // Case" at ₱60/Case), not necessarily base-unit pieces. Convert once, here at
            // the boundary, to the same base-unit-piece contract every other stock/cost
            // table in this codebase uses (inventory_batches.unit_cost, products.cost,
            // stock movements): quantity * factor pieces removed, cost / factor per piece.
            // The factor cancels back out in quantity*cost, so bad_order_items still
            // reflects the same peso value the receiver actually entered.
            const factor = toSafeNumber(item.sellingUnitFactor) || 1;
            const quantityRemoved = (parseFloat(item.quantity) || 0) * factor;
            const perPieceCost = toSafeNumber(item.cost) / factor;

            await connection.query(insertItemQuery, [
                itemId,
                badOrderId,
                item.productId,
                item.productName,
                quantityRemoved,
                perPieceCost,
                item.reason,
                item.description || null,
            ]);

            // Write off this product's own stock, which is already in base units.
            // One product, one stock figure — nothing cascades to another product.
            if (quantityRemoved > 0) {
                await updateStockAndRecordMovement(
                    item.productId,
                    -quantityRemoved,
                    'adjustment', // Using adjustment as the movement type for bad orders
                    badOrderId,
                    'adjustment',
                    `Bad Order: ${item.reason || 'Not specified'} (${badOrderId})`,
                    connection
                );
            }
        }

        return { success: true, badOrderId };
    });
  } catch (error: any) {
    console.error('Error in processBadOrderCreation:', error);
    return { success: false, error: error.message };
  }
}
