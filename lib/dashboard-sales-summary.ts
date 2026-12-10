import { query } from '@/lib/mysql';
import { backofficeInvoiceSql } from '@/lib/backoffice-sales';
import { posSaleSql } from '@/lib/pos-sales';
import { lineDateExpr } from '@/lib/profit';
import { saleItemRevenueSql } from '@/lib/sale-item-revenue';
import { toLocalYmd } from '@/lib/fiscal-utils';

export type SummaryRange = { from?: string; to?: string };

export type SalesSummary = {
  revenue: number;
  transactions: number;
  /** Base units (pieces): quantity × selling_unit_factor, net of returns. */
  itemsSold: number;
};

/**
 * Revenue, transaction count and items sold for a date range (both ends
 * inclusive, either may be omitted) — the dashboard KPI cards.
 *
 * The same rules as the month figures in /api/reports/stats, so a range of
 * "this month" gives the same numbers:
 *   - POS: non-void, non-training sales (lib/pos-sales.ts), dated by
 *     invoice_date. Revenue is st.total net of RETURNS, a return counted on the
 *     day it was returned (st.total never shrinks when one is added).
 *   - Items sold scale each line by selling_unit_factor (1 case = 60 pieces);
 *     a return line is dated by when it was returned (lineDateExpr).
 *   - Back-office invoices (lib/backoffice-sales.ts), dated by invoice_date.
 */
export async function getSalesSummary(range: SummaryRange): Promise<SalesSummary> {
  const POS = posSaleSql('st');
  const BO = backofficeInvoiceSql('sinv');
  const SI_REV = saleItemRevenueSql('si');

  // Builds "AND <expr> >= ? AND <expr> <= ?" for whichever ends are set, and
  // pushes their values onto `params` in the order the SQL uses them.
  const params: string[] = [];
  const within = (expr: string) => {
    let sql = '';
    if (range.from) {
      sql += ` AND ${expr} >= ?`;
      params.push(range.from);
    }
    if (range.to) {
      sql += ` AND ${expr} <= ?`;
      params.push(range.to);
    }
    return sql;
  };

  // Template literals evaluate left to right, so `params` is filled in the
  // same order as the placeholders appear.
  const sql = `
    SELECT
      ((SELECT COALESCE(SUM(st.total), 0) FROM sales_transactions st
         WHERE ${POS}${within('DATE(st.invoice_date)')})
       + (SELECT COALESCE(SUM(${SI_REV}), 0)
            FROM sale_items si JOIN sales_transactions st ON si.sale_id = st.id
           WHERE ${POS} AND si.quantity < 0${within('DATE(si.created_at)')})
       + (SELECT COALESCE(SUM(sinv.total), 0) FROM sales_invoices sinv
           WHERE ${BO}${within('DATE(sinv.invoice_date)')})
      ) AS revenue,
      ((SELECT COUNT(*) FROM sales_transactions st
         WHERE ${POS}${within('DATE(st.invoice_date)')})
       + (SELECT COUNT(*) FROM sales_invoices sinv
           WHERE ${BO}${within('DATE(sinv.invoice_date)')})
      ) AS transactions,
      ((SELECT COALESCE(SUM(si.quantity * COALESCE(si.selling_unit_factor, 1)), 0)
          FROM sale_items si JOIN sales_transactions st ON si.sale_id = st.id
         WHERE ${POS}${within(`DATE(${lineDateExpr('si', 'st.invoice_date')})`)})
       + (SELECT COALESCE(SUM(sii.quantity * COALESCE(sii.selling_unit_factor, 1)), 0)
            FROM sales_invoice_items sii JOIN sales_invoices sinv ON sii.sales_invoice_id = sinv.id
           WHERE ${BO}${within('DATE(sinv.invoice_date)')})
      ) AS items_sold`;

  const [row] = (await query(sql, params)) as any[];
  return {
    revenue: parseFloat(row?.revenue) || 0,
    transactions: parseInt(row?.transactions, 10) || 0,
    itemsSold: parseFloat(row?.items_sold) || 0,
  };
}

/**
 * The period to compare a range against. Null for an open-ended range.
 *
 * A range inside one month that starts on the 1st compares with the same days
 * of the month before — Dec 1–10 with Nov 1–10, all of November with all of
 * October — because that is how a store reads "this month so far". Any other
 * range compares with the equal-length period ending the day before it.
 */
export function previousPeriod(range: SummaryRange): { from: string; to: string } | null {
  if (!range.from || !range.to) return null;
  const parse = (s: string) => {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d);
  };
  const from = parse(range.from);
  const to = parse(range.to);

  const sameMonth = from.getFullYear() === to.getFullYear() && from.getMonth() === to.getMonth();
  if (from.getDate() === 1 && sameMonth) {
    const lastDay = (y: number, m: number) => new Date(y, m + 1, 0).getDate();
    const prevStart = new Date(from.getFullYear(), from.getMonth() - 1, 1);
    const prevLast = lastDay(prevStart.getFullYear(), prevStart.getMonth());
    const toIsMonthEnd = to.getDate() === lastDay(to.getFullYear(), to.getMonth());
    const prevEndDay = toIsMonthEnd ? prevLast : Math.min(to.getDate(), prevLast);
    return {
      from: toLocalYmd(prevStart),
      to: toLocalYmd(new Date(prevStart.getFullYear(), prevStart.getMonth(), prevEndDay)),
    };
  }

  const days = Math.round((to.getTime() - from.getTime()) / 86_400_000) + 1;
  const prevTo = new Date(from);
  prevTo.setDate(prevTo.getDate() - 1);
  const prevFrom = new Date(prevTo);
  prevFrom.setDate(prevFrom.getDate() - (days - 1));
  return { from: toLocalYmd(prevFrom), to: toLocalYmd(prevTo) };
}
