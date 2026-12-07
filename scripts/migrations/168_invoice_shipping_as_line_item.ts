import { registerMigration, Migration } from './runner';
import { withTransaction } from '../../lib/mysql';
import { ensureShippingProduct, SHIPPING_PRODUCT_ID, SHIPPING_PRODUCT_NAME } from '../../lib/shipping-line';

/**
 * Back-office invoice shipping becomes a "Shipping Fee" ITEM LINE.
 *
 * Invoices used to carry shipping only in `sales_invoices.shipping`, so Sales
 * by Product (which sums invoice lines) came out short of Sales Transactions
 * (which sums invoice totals) by exactly the shipping. New invoices now bill
 * it as a line of the Shipping Fee service product (lib/shipping-line.ts);
 * this converts the invoices written before that.
 *
 * Per invoice: one non-VATable line, quantity 1, price = shipping, then
 * shipping = 0. `total`, `vat_amount` and `amount_paid` are untouched, so no
 * balance moves. The line id is `<invoice id>_shipping`, which is how down()
 * finds the lines this created.
 */
const migration: Migration = {
  name: '168_invoice_shipping_as_line_item',
  timestamp: '2026-12-07_10-00-00',

  async up(): Promise<void> {
    await withTransaction(async (conn) => {
      const [rows]: any = await conn.query(
        `SELECT id, shipping FROM sales_invoices
          WHERE transaction_source = 'Backoffice' AND COALESCE(shipping, 0) > 0
          FOR UPDATE`,
      );
      if (!rows.length) {
        console.log('✅ No invoice carries a shipping amount; nothing to convert');
        return;
      }
      await ensureShippingProduct(conn);
      for (const r of rows) {
        await conn.query(
          `INSERT INTO sales_invoice_items (
             id, sales_invoice_id, product_id, product_name, quantity, price, vatable, created_at
           ) VALUES (?, ?, ?, ?, 1, ?, 0, NOW())`,
          [`${r.id}_shipping`, r.id, SHIPPING_PRODUCT_ID, SHIPPING_PRODUCT_NAME, r.shipping],
        );
        await conn.query('UPDATE sales_invoices SET shipping = 0 WHERE id = ?', [r.id]);
      }
      console.log(`✅ Shipping moved to a Shipping Fee line on ${rows.length} invoice(s)`);
    });
  },

  async down(): Promise<void> {
    await withTransaction(async (conn) => {
      const [lines]: any = await conn.query(
        `SELECT id, sales_invoice_id, price FROM sales_invoice_items
          WHERE product_id = ? AND id LIKE '%\\_shipping'`,
        [SHIPPING_PRODUCT_ID],
      );
      for (const l of lines) {
        await conn.query('UPDATE sales_invoices SET shipping = ? WHERE id = ?', [l.price, l.sales_invoice_id]);
        await conn.query('DELETE FROM sales_invoice_items WHERE id = ?', [l.id]);
      }
    });
  },
};

registerMigration(migration);
