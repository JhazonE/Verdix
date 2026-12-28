import { toLocalYmd } from '@/lib/fiscal-utils';
import { NextRequest, NextResponse } from 'next/server';
import { v4 as uuidv4 } from 'uuid';
import { withTransaction, query } from '../../../../lib/mysql';
import { assertNoPackages } from '@/lib/package-components-db';
import { PACKAGE_SALES_REFUSAL, isPackageRefusal } from '@/lib/package-components';
import {
  SHIPPING_PRODUCT_ID,
  SHIPPING_PRODUCT_NAME,
  ensureShippingProduct,
  shippingAmount,
} from '@/lib/shipping-line';
import { recordInvoiceServiceCosts } from '@/lib/invoice-service-cost';

export async function POST(request: NextRequest) {
  try {
    const { orderId } = await request.json();

    if (!orderId) {
      return NextResponse.json(
        { success: false, error: 'Order ID is required' },
        { status: 400 }
      );
    }

    const result = await withTransaction(async (conn) => {
      // Fetch the order with its items
      const [orders] = await conn.execute(
        `SELECT so.*, c.name as customer_name, c.contact_number, c.sales_area, sp.name as sales_person
         FROM sales_orders so
         JOIN customers c ON so.customer_id = c.id
         LEFT JOIN sales_persons sp ON so.sales_person_id = sp.id
         WHERE so.id = ?`,
        [orderId]
      );

      const order = (orders as any[])[0];
      if (!order) {
        throw new Error('Order not found');
      }

      // An invoice can only be made from a Delivered order, and only once.
      if (order.status !== 'Delivered') {
        throw new Error(`An invoice can only be created from a Delivered order (current status: ${order.status}).`);
      }
      const [existing] = await conn.execute(
        `SELECT id FROM sales_invoices WHERE sales_order_id = ? LIMIT 1`,
        [orderId]
      );
      if ((existing as any[]).length > 0) {
        throw new Error('An invoice has already been created for this sales order.');
      }

      // Fetch order items
      const [items] = await conn.execute(
        `SELECT soi.*, p.name as product_name, p.unit_of_measure
         FROM sales_order_items soi
         LEFT JOIN products p ON soi.product_id = p.id
         WHERE soi.sales_order_id = ?`,
        [orderId]
      );

      // Packages are sold from the POS only. Refused before the invoice is written.
      await assertNoPackages((items as any[]).map((item: any) => item.product_id), PACKAGE_SALES_REFUSAL, conn);

      // Create invoice record using sales order reference as invoice reference
      const invoiceId = `INV-${uuidv4()}`;
      const invoiceReference = order.reference || `INV-${uuidv4()}`;
      const invoiceDate = toLocalYmd(new Date());
      const dueDate = order.delivery_date || invoiceDate;

      // A sales order's `total` excludes shipping (it lives in its own column
      // there), while an invoice's total is what the customer owes — so the
      // shipping is added here, the same way Add Invoice folds it in.
      // On the invoice it is billed as a "Shipping Fee" item line (written
      // with the other lines below), so the header's shipping column stays 0.
      // See lib/shipping-line.ts.
      const shipping = shippingAmount(order.shipping);
      const invoiceTotal = Number(order.total || 0) + shipping;
      if (shipping > 0) await ensureShippingProduct(conn);
      // The order's total already includes its VAT; carry the amount across
      // so the invoice can show it. Without it the invoice view and prints
      // rebuilt GRAND TOTAL as items + shipping and dropped the VAT.
      const vatAmount = Number(order.vat_amount || 0);

      await conn.execute(
        `INSERT INTO sales_invoices (id, reference, sales_order_id, customer_id, invoice_date, due_date, total, vat_amount, shipping, payment_method, sales_person_id, status, transaction_source, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Backoffice', ?, NOW(), NOW())`,
        [
          invoiceId,
          invoiceReference,
          orderId,
          order.customer_id,
          invoiceDate,
          dueDate,
          invoiceTotal,
          vatAmount,
          0,
          order.payment_method || 'CASH',
          order.sales_person_id || null,
          'Pending',
          order.notes || '',
        ]
      );

      // Create invoice items. Carry the order line's selling unit forward —
      // sales_order_items already records it — so a later void of this
      // invoice restocks by the right factor instead of assuming base units.
      // `vatable` comes across too, so each line's VAT box matches the order.
      // The order's shipping is appended as a non-VATable Shipping Fee line.
      const invoiceLines: any[] = shipping > 0
        ? [...(items as any[]), {
            product_id: SHIPPING_PRODUCT_ID,
            product_name: SHIPPING_PRODUCT_NAME,
            unit_of_measure: null,
            quantity: 1,
            price: shipping,
            vatable: 0,
          }]
        : (items as any[]);
      for (const item of invoiceLines) {
        const itemId = `INV-ITEM-${uuidv4()}`;
        await conn.execute(
          `INSERT INTO sales_invoice_items (
             id, sales_invoice_id, product_id, product_name, quantity, price,
             selling_unit_id, selling_unit_name, selling_unit_factor, vatable,
             cost_at_sale, batch_source, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
          [
            itemId,
            invoiceId,
            item.product_id,
            item.product_name,
            item.quantity,
            item.price,
            item.selling_unit_id ?? null,
            item.selling_unit_name ?? null,
            item.selling_unit_factor ?? null,
            item.vatable ? 1 : 0,
            // Recorded when the order was delivered (that is when the stock
            // left). NULL on orders delivered before migration 173.
            item.cost_at_sale ?? null,
            item.batch_source == null || typeof item.batch_source === 'string'
              ? item.batch_source ?? null
              : JSON.stringify(item.batch_source),
          ]
        );
      }

      await recordInvoiceServiceCosts(conn, invoiceId);

      // Advance the order to Invoiced (also enforces the once-only rule via status)
      await conn.execute("UPDATE sales_orders SET status = 'Invoiced', updated_at = NOW() WHERE id = ?", [orderId]);

      // Return the created invoice as a Sale object
      return {
        success: true,
        data: {
          id: invoiceId,
          customer: {
            id: order.customer_id,
            name: order.customer_name,
            contactNumber: order.contact_number,
            salesArea: order.sales_area,
          },
          invoiceDate,
          reference: invoiceReference,
          items: invoiceLines.map((item: any) => ({
            product: {
              id: item.product_id,
              name: item.product_name,
              unit: item.unit_of_measure || 'pc',
            },
            quantity: Number(item.quantity),
            price: Number(item.price),
            vatable: Boolean(item.vatable),
          })),
          vatAmount,
          total: invoiceTotal,
          formattedTotal: `₱${invoiceTotal.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
          paymentMethod: order.payment_method || 'CASH',
          status: 'Pending',
          dueDate,
          salesPerson: order.sales_person || 'N/A',
          notes: order.notes || '',
          // Billed as the Shipping Fee line above, not as a header amount.
          shipping: 0,
        },
      };
    });

    return NextResponse.json(result);
  } catch (error: any) {
    console.error('Invoice creation error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to create invoice' },
      { status: isPackageRefusal(error) ? 400 : 500 }
    );
  }
}
