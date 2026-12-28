type Exec = { query: (sql: string, params?: any[]) => Promise<any> };

/**
 * Record what each SERVICE line of a back-office invoice cost on the day it was
 * sold. Call once the invoice's lines are inserted, in the same transaction.
 *
 * Stocked lines get `cost_at_sale` from their batches, but a service has none,
 * so its lines were left NULL. Reports then fell back to today's
 * `products.cost`, and editing a service's cost moved the profit of invoices
 * already filed. The POS has always recorded it (lib/pos/process-sale-leg.ts).
 *
 * Per SELLING unit, like every cost_at_sale (see lib/cost-of-sale.ts). A service
 * with no cost on record stays NULL, never 0, so entering the cost later still
 * corrects the line.
 */
export async function recordInvoiceServiceCosts(db: Exec, invoiceId: string): Promise<void> {
  await db.query(
    `UPDATE sales_invoice_items sii
     JOIN products p ON p.id = sii.product_id AND p.type = 'service'
     SET sii.cost_at_sale = p.cost * COALESCE(sii.selling_unit_factor, 1)
     WHERE sii.sales_invoice_id = ? AND sii.cost_at_sale IS NULL`,
    [invoiceId],
  );
}
