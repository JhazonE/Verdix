import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/mysql';
import { posSaleSql } from '@/lib/pos-sales';
import { backofficeInvoiceSql } from '@/lib/backoffice-sales';
import { packageComponentLinesSql } from '@/lib/package-components';
import { REORDER_FALLBACK_DAYS, type ReorderSuggestionData } from '@/lib/reorder-suggestion';

/**
 * Units of one product sold since it was last delivered on a purchase order —
 * the "sold" half of the Add Purchase Order wand's suggestion
 * (lib/reorder-suggestion.ts adds the reorder point and converts to the line's
 * selling unit).
 *
 * "Last delivery" is the newest inventory batch a PO receipt created for this
 * product (lib/purchase-actions.ts writes one per received line, with
 * purchase_order_id set and source_type 'purchase'). Its created_at is a full
 * timestamp, so sales earlier on the delivery day are not counted. A product
 * never received on a PO falls back to the last REORDER_FALLBACK_DAYS days.
 *
 * Sold lines follow the velocity report's definition (app/api/reports/velocity),
 * in BASE units:
 *  - POS sale_items under a real sale (posSaleSql: not void/returned/training).
 *    A return is a negative line stamped when it was returned, so filtering on
 *    si.created_at nets it against the window it happened in.
 *  - Components consumed inside packages, on the same POS conditions.
 *  - Back-office invoice lines (backofficeInvoiceSql), by when they were made.
 *
 * The cutoff is formatted by MySQL and passed back as a string so it is read in
 * the same session timezone it was written in — no JS Date round-trip.
 */
export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;

    const [cutoff] = (await query(
      `SELECT DATE_FORMAT(
                COALESCE(last.delivered_at, NOW() - INTERVAL ? DAY),
                '%Y-%m-%d %H:%i:%s') AS since,
              last.delivered_at IS NOT NULL AS from_delivery,
              (SELECT p.reorder_point FROM products p WHERE p.id = ?) AS reorder_point
         FROM (SELECT MAX(ib.created_at) AS delivered_at
                 FROM inventory_batches ib
                WHERE ib.product_id = ?
                  AND ib.purchase_order_id IS NOT NULL
                  AND ib.source_type = 'purchase') AS last`,
      [REORDER_FALLBACK_DAYS, id, id]
    )) as any[];
    const since: string = cutoff.since;

    const posWhere = `${posSaleSql('st')} AND si.created_at >= ?`;
    const [sold] = (await query(
      `SELECT COALESCE(SUM(line.base_qty), 0) AS sold
         FROM (
           SELECT si.quantity * COALESCE(si.selling_unit_factor, 1) AS base_qty
             FROM sale_items si
             JOIN sales_transactions st ON st.id = si.sale_id
            WHERE si.product_id = ? AND ${posWhere}
           UNION ALL
           SELECT comp.base_qty
             FROM ( ${packageComponentLinesSql(`pc.component_product_id = ? AND ${posWhere}`)} ) AS comp
           UNION ALL
           SELECT sii.quantity * COALESCE(sii.selling_unit_factor, 1) AS base_qty
             FROM sales_invoice_items sii
             JOIN sales_invoices sinv ON sinv.id = sii.sales_invoice_id
            WHERE sii.product_id = ?
              AND ${backofficeInvoiceSql('sinv')}
              AND sinv.created_at >= ?
         ) AS line`,
      [id, since, id, since, id, since]
    )) as any[];

    const data: ReorderSuggestionData = {
      soldBase: Number(sold?.sold) || 0,
      reorderPointBase: Number(cutoff.reorder_point) || 0,
      since,
      fromLastDelivery: Number(cutoff.from_delivery) === 1,
    };
    return NextResponse.json({ success: true, data });
  } catch (error) {
    console.error('Error fetching reorder suggestion:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to fetch reorder suggestion' },
      { status: 500 }
    );
  }
}
