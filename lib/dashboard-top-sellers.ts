import { query } from '@/lib/mysql';
import { backofficeInvoiceSql } from '@/lib/backoffice-sales';
import { posSaleSql } from '@/lib/pos-sales';
import { lineDateExpr } from '@/lib/profit';
import { saleItemRevenueSql } from '@/lib/sale-item-revenue';

export type TopSellerRange = {
  /** Inclusive, 'YYYY-MM-DD'. Omitted = no lower bound. */
  from?: string;
  /** Inclusive, 'YYYY-MM-DD'. Omitted = no upper bound. */
  to?: string;
};

export type TopSellers = {
  topProducts: { name: string; sales: number }[];
  salesByCategory: { name: string; value: number }[];
};

const YMD = /^\d{4}-\d{2}-\d{2}$/;
export const isYmd = (s: string | null | undefined): s is string => !!s && YMD.test(s);

/**
 * Dashboard "Top Selling Products" and "Sales by Category", optionally limited
 * to a date range.
 *
 * Same definition of a sale as the rest of the dashboard:
 *   - POS: sale_items under a non-void, non-training sale (lib/pos-sales.ts).
 *     A sale line is dated by its sale's invoice_date; a RETURN line by when it
 *     was returned (lineDateExpr), so a return nets against the period it
 *     happened in — the same rule as Sales by Date and the revenue cards.
 *   - Back-office invoices (lib/backoffice-sales.ts), dated by invoice_date.
 *
 * The two sources are summed per product/category BEFORE the top 5 is cut: a
 * product can be 6th in each source and 1st overall.
 */
export async function getTopSellers(range: TopSellerRange = {}): Promise<TopSellers> {
  const POS = posSaleSql('st');
  const BO = backofficeInvoiceSql('sinv');
  const SI_REV = saleItemRevenueSql('si');
  const posDate = `DATE(${lineDateExpr('si', 'st.invoice_date')})`;
  const boDate = 'DATE(sinv.invoice_date)';

  const posConds: string[] = [];
  const boConds: string[] = [];
  const params: string[] = [];
  if (range.from) {
    posConds.push(`${posDate} >= ?`);
    boConds.push(`${boDate} >= ?`);
    params.push(range.from);
  }
  if (range.to) {
    posConds.push(`${posDate} <= ?`);
    boConds.push(`${boDate} <= ?`);
    params.push(range.to);
  }
  const posWhere = [POS, ...posConds].join(' AND ');
  const boWhere = [BO, ...boConds].join(' AND ');

  const [productsPos, productsBo, categoryPos, categoryBo] = (await Promise.all([
    query(
      `SELECT si.product_id AS product_id, si.product_name AS name, SUM(${SI_REV}) AS sales
         FROM sale_items si
         JOIN sales_transactions st ON si.sale_id = st.id
        WHERE ${posWhere}
        GROUP BY si.product_id, si.product_name`,
      params,
    ),
    query(
      `SELECT sii.product_id AS product_id, sii.product_name AS name, SUM(sii.quantity * sii.price) AS sales
         FROM sales_invoice_items sii
         JOIN sales_invoices sinv ON sii.sales_invoice_id = sinv.id
        WHERE ${boWhere}
        GROUP BY sii.product_id, sii.product_name`,
      params,
    ),
    query(
      `SELECT IFNULL(p.category, 'Uncategorized') AS name, SUM(${SI_REV}) AS value
         FROM sale_items si
         JOIN sales_transactions st ON si.sale_id = st.id
         JOIN products p ON si.product_id = p.id
        WHERE ${posWhere}
        GROUP BY p.category`,
      params,
    ),
    query(
      `SELECT IFNULL(p.category, 'Uncategorized') AS name, SUM(sii.quantity * sii.price) AS value
         FROM sales_invoice_items sii
         JOIN sales_invoices sinv ON sii.sales_invoice_id = sinv.id
         JOIN products p ON sii.product_id = p.id
        WHERE ${boWhere}
        GROUP BY p.category`,
      params,
    ),
  ])) as any[][];

  const productTotals = new Map<string, { name: string; sales: number }>();
  for (const r of [...productsPos, ...productsBo]) {
    const key = String(r.product_id);
    const prev = productTotals.get(key);
    productTotals.set(key, { name: r.name, sales: (prev?.sales || 0) + parseFloat(r.sales) });
  }
  const topProducts = [...productTotals.values()]
    .filter((p) => p.sales !== 0)
    .sort((a, b) => b.sales - a.sales)
    .slice(0, 5);

  const categoryTotals = new Map<string, number>();
  for (const r of [...categoryPos, ...categoryBo]) {
    categoryTotals.set(r.name, (categoryTotals.get(r.name) || 0) + parseFloat(r.value));
  }
  const salesByCategory = [...categoryTotals.entries()]
    .filter(([, value]) => value !== 0)
    .map(([name, value]) => ({ name, value }));

  return { topProducts, salesByCategory };
}
