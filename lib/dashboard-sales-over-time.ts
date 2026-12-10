import { query } from '@/lib/mysql';
import { backofficeInvoiceSql } from '@/lib/backoffice-sales';
import { posSaleSql } from '@/lib/pos-sales';
import { saleItemRevenueSql } from '@/lib/sale-item-revenue';
import { toLocalYmd } from '@/lib/fiscal-utils';

export type SalesOverTimeRange = {
  /** Inclusive 'YYYY-MM-DD'. Omitted = from the first recorded sale. */
  from?: string;
  /** Inclusive 'YYYY-MM-DD'. Omitted = today. */
  to?: string;
};

export type SalesPoint = {
  /** 'YYYY-MM-DD' for a day, 'YYYY-MM' for a month. */
  key: string;
  /** Axis label: "Dec 5" or "Dec 2026". */
  label: string;
  /** Tooltip label: "Sat, Dec 5, 2026" or "December 2026". */
  fullLabel: string;
  sales: number;
};

export type SalesOverTime = {
  granularity: 'day' | 'month';
  from: string;
  to: string;
  points: SalesPoint[];
};

/** Ranges longer than this are shown per month — 365 daily points is a smear. */
export const MAX_DAILY_POINTS = 92;

const parseYmd = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d);
};

/**
 * Revenue per day (or per month for long ranges) for the dashboard's Sales Over
 * Time chart.
 *
 * Same definition of revenue as the dashboard's Revenue card and Sales by Date:
 *   - POS: st.total of every non-void, non-training sale, dated by invoice_date;
 *     a RETURN (negative sale_items line) is subtracted on the day it was
 *     returned — st.total never shrinks when one is added.
 *   - Back-office invoices (lib/backoffice-sales.ts), dated by invoice_date.
 *
 * Every day/month in the range gets a point, ₱0 when nothing sold, so a gap in
 * trade shows as a gap rather than a line drawn across it.
 */
export async function getSalesOverTime(range: SalesOverTimeRange = {}): Promise<SalesOverTime> {
  const POS = posSaleSql('st');
  const BO = backofficeInvoiceSql('sinv');
  const SI_REV = saleItemRevenueSql('si');

  const to = range.to || toLocalYmd(new Date());
  let from = range.from;
  if (!from) {
    const [row] = (await query(
      `SELECT DATE_FORMAT(MIN(d), '%Y-%m-%d') AS first_date FROM (
         SELECT MIN(st.invoice_date) AS d FROM sales_transactions st WHERE ${POS}
         UNION ALL
         SELECT MIN(sinv.invoice_date) FROM sales_invoices sinv WHERE ${BO}
       ) firsts`,
    )) as any[];
    from = row?.first_date || to;
  }
  if (from! > to) from = to;

  // Dates come back as 'YYYY-MM-DD' strings (not Date objects) so the sources
  // merge by key without timezone drift.
  const [posRows, boRows] = (await Promise.all([
    query(
      `SELECT date, SUM(sales) AS sales FROM (
         SELECT DATE_FORMAT(st.invoice_date, '%Y-%m-%d') AS date, st.total AS sales
           FROM sales_transactions st
          WHERE ${POS} AND DATE(st.invoice_date) BETWEEN ? AND ?
         UNION ALL
         SELECT DATE_FORMAT(si.created_at, '%Y-%m-%d') AS date, ${SI_REV} AS sales
           FROM sale_items si JOIN sales_transactions st ON si.sale_id = st.id
          WHERE ${POS} AND si.quantity < 0 AND DATE(si.created_at) BETWEEN ? AND ?
       ) d
       GROUP BY date`,
      [from, to, from, to],
    ),
    query(
      `SELECT DATE_FORMAT(sinv.invoice_date, '%Y-%m-%d') AS date, SUM(sinv.total) AS sales
         FROM sales_invoices sinv
        WHERE ${BO} AND DATE(sinv.invoice_date) BETWEEN ? AND ?
        GROUP BY DATE_FORMAT(sinv.invoice_date, '%Y-%m-%d')`,
      [from, to],
    ),
  ])) as any[][];

  const dayTotals = new Map<string, number>();
  for (const r of [...posRows, ...boRows]) {
    dayTotals.set(r.date, (dayTotals.get(r.date) || 0) + parseFloat(r.sales));
  }

  const start = parseYmd(from!);
  const end = parseYmd(to);
  const days = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
  const granularity: 'day' | 'month' = days > MAX_DAILY_POINTS ? 'month' : 'day';

  const points: SalesPoint[] = [];
  if (granularity === 'day') {
    for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      const key = toLocalYmd(d);
      points.push({
        key,
        label: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        fullLabel: d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }),
        sales: dayTotals.get(key) ?? 0,
      });
    }
  } else {
    const monthTotals = new Map<string, number>();
    for (const [ymd, sales] of dayTotals) {
      const k = ymd.slice(0, 7);
      monthTotals.set(k, (monthTotals.get(k) || 0) + sales);
    }
    for (const d = new Date(start.getFullYear(), start.getMonth(), 1); d <= end; d.setMonth(d.getMonth() + 1)) {
      const key = toLocalYmd(d).slice(0, 7);
      points.push({
        key,
        label: d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' }),
        fullLabel: d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }),
        sales: monthTotals.get(key) ?? 0,
      });
    }
  }

  return { granularity, from: from!, to, points };
}
