import { toLocalDateTime } from '@/lib/fiscal-utils';
import { NextRequest, NextResponse } from 'next/server';
import { withTransaction } from '../../../../../lib/mysql';
import { baseQuantity } from '@/lib/selling-units';
import { updateStockAndRecordMovement } from '@/lib/stock-movements';
import { isService } from '@/lib/product-type';
import { assertNoPackages } from '@/lib/package-components-db';
import { PACKAGE_SALES_REFUSAL, isPackageRefusal } from '@/lib/package-components';

const VAT_RATE = 0.12;

// Statuses for which inventory has already been deducted (deduction happens at delivery).
const STOCK_DEDUCTED_STATUSES = ['Delivered', 'Invoiced', 'Returned'];

// Helper function to format ISO date strings to MySQL format
function formatDateForMySQL(dateValue: string | null | undefined): string | null {
    if (!dateValue) return null;
    try {
        const date = new Date(dateValue);
        if (isNaN(date.getTime())) return null;
        // Format as YYYY-MM-DD HH:MM:SS
        return toLocalDateTime(date);
    } catch {
        return null;
    }
}

export async function DELETE(
    request: NextRequest,
    { params }: { params: { id: string } | Promise<{ id: string }> }
) {
    const resolvedParams = params instanceof Promise ? await params : params;
    const orderId = resolvedParams.id;

    try {
        return await withTransaction(async (connection) => {
            // Only reverse stock if it was actually deducted (i.e. the order was delivered).
            // Pending orders never touched inventory, so there is nothing to restore.
            const [orderRows]: any = await connection.query('SELECT status FROM sales_orders WHERE id = ?', [orderId]);
            const orderStatus = orderRows[0]?.status;
            const wasStockDeducted = STOCK_DEDUCTED_STATUSES.includes(orderStatus);

            if (wasStockDeducted) {
                // Services are excluded: no stock left on delivery, so there is
                // nothing to give back. Restoring them would invent inventory
                // for something that has none.
                const [items]: any = await connection.query(
                    `SELECT soi.product_id, soi.quantity, soi.selling_unit_factor, p.type
                     FROM sales_order_items soi
                     LEFT JOIN products p ON p.id = soi.product_id
                     WHERE soi.sales_order_id = ?`,
                    [orderId]
                );
                for (const item of items.filter((i: any) => !isService(i))) {
                    // Restore exactly the base units the delivery took. The factor
                    // is the one RECORDED on the order line — a unit edited since
                    // delivery must not change how much the reversal gives back.
                    // NULL means factor 1 (rows written before selling units).
                    const factor = Number(item.selling_unit_factor ?? 1);
                    const qty = Number(item.quantity);
                    if (!Number.isFinite(qty)) {
                        throw new Error(
                            `Invalid quantity on order item for product ${item.product_id}: ${item.quantity}`
                        );
                    }
                    await updateStockAndRecordMovement(
                        item.product_id,
                        baseQuantity(qty, factor),
                        'adjustment',
                        orderId,
                        'adjustment',
                        `Reversal of Sales Order: ${orderId}`,
                        connection as any
                    );
                }
            }

            // Delete items then order
            await connection.query('DELETE FROM sales_order_items WHERE sales_order_id = ?', [orderId]);
            await connection.query('DELETE FROM sales_orders WHERE id = ?', [orderId]);

            return NextResponse.json({
                success: true,
                message: wasStockDeducted
                    ? 'Sales order deleted and stock reversed successfully'
                    : 'Sales order deleted successfully'
            });
        });
    } catch (error) {
        console.error('Error deleting sales order:', error);
        return NextResponse.json(
            { success: false, error: 'Failed to delete sales order' },
            { status: 500 }
        );
    }
}

export async function PUT(
    request: NextRequest,
    { params }: { params: { id: string } | Promise<{ id: string }> }
) {
    const resolvedParams = params instanceof Promise ? await params : params;
    const orderId = resolvedParams.id;

    try {
        const body = await request.json();
        const {
            customer,
            orderDate,
            deliveryDate,
            reference,
            deliveryAddress,
            paymentMethod,
            paymentReference,
            status,
            shipping,
            warehouse,
            salesPerson,
            note,
            items
        } = body;

        // Packages are sold from the POS only. Refused before the old items are deleted.
        await assertNoPackages(
            (items ?? []).map((item: any) => item.product?.id).filter(Boolean),
            PACKAGE_SALES_REFUSAL
        );

        return await withTransaction(async (connection) => {
            // Editing is only permitted on Pending orders, which have NOT deducted
            // stock yet — so updating one never touches inventory.
            const [orderRows]: any = await connection.query('SELECT status FROM sales_orders WHERE id = ?', [orderId]);
            const orderStatus = orderRows[0]?.status;
            if (orderStatus && orderStatus !== 'Pending') {
                return NextResponse.json(
                    { success: false, error: `Only a Pending order can be edited (current status: ${orderStatus}).` },
                    { status: 400 }
                );
            }

            // Replace items
            await connection.query('DELETE FROM sales_order_items WHERE sales_order_id = ?', [orderId]);

            // Same VAT-exclusive, per-line `vatable` computation as POST —
            // see the comment there. Shipping is likewise not folded into
            // `total` here, matching this route's pre-existing behavior.
            let itemsTotal = 0;
            let vatAmount = 0;
            for (const item of items) {
                const lineTotal = item.price * item.quantity;
                itemsTotal += lineTotal;
                if (item.vatable) vatAmount += lineTotal * VAT_RATE;
            }
            const total = itemsTotal + vatAmount;

            const updateOrderQuery = `
                UPDATE sales_orders SET
                    customer_id = ?, order_date = ?, delivery_date = ?, reference = ?,
                    delivery_address = ?, total = ?, vat_amount = ?, payment_method = ?, payment_reference = ?, status = ?,
                    shipping = ?, warehouse_id = ?, sales_person_id = ?, note = ?, updated_at = NOW()
                WHERE id = ?
            `;
            await connection.query(updateOrderQuery, [
                customer.id, formatDateForMySQL(orderDate), formatDateForMySQL(deliveryDate), reference || null,
                deliveryAddress || null, total, vatAmount, paymentMethod, paymentReference || null, status || 'Pending',
                shipping || 0, warehouse || null, salesPerson || null, note || null,
                orderId
            ]);

            const insertItemQuery = `
                INSERT INTO sales_order_items (
                  id, sales_order_id, product_id, product_name, quantity, price,
                  selling_unit_id, selling_unit_name, selling_unit_factor, vatable
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              `;
            for (let i = 0; i < items.length; i++) {
                const item = items[i];
                const itemId = `SOI-${Date.now()}-${i + 1}-${Math.random().toString(36).substr(2, 5)}`;
                await connection.query(insertItemQuery, [
                    itemId, orderId, item.product.id, item.product.name, item.quantity, item.price,
                    item.sellingUnitId ?? null, item.sellingUnitName ?? null, item.sellingUnitFactor ?? null,
                    item.vatable ? 1 : 0,
                ]);
            }

            return NextResponse.json({
                success: true,
                message: 'Sales order updated successfully',
                data: { id: orderId }
            });
        });
    } catch (error) {
        console.error('Error updating sales order:', error);
        if (isPackageRefusal(error)) {
            return NextResponse.json(
                { success: false, error: (error as Error).message },
                { status: 400 }
            );
        }
        return NextResponse.json(
            { success: false, error: 'Failed to update sales order' },
            { status: 500 }
        );
    }
}
