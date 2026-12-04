import { query } from '../mysql';
import { ensureBuyerColumns } from '../ensure-buyer-columns';
import { ensureXReadingSnapshotColumn } from '../ensure-x-reading-snapshot';
import { SALE_DOCUMENT_SELECT, hydrateSales } from '../pos/sale-documents';
import { loadFiledZReadings } from '../z-reading-filed';
import { supplierFromRow } from '../supplier-footer';
import { mapSaleToReceiptDetails } from '@/app/(app)/pos/recent-sales/recent-sales-utils';
import type { EJCredit, EJInvoice, EJournalData, EJXReading } from './types';

const VOID_STATUSES = ['void', 'voided', 'cancelled'];
const marks = (values: unknown[]) => values.map(() => '?').join(',');

export async function fetchEJournalData(date: string, terminalId?: string): Promise<EJournalData> {
  const terminal = terminalId && terminalId !== 'all' ? terminalId : null;
  const scope = (column: string) => (terminal ? ` AND ${column} = ?` : '');
  const params = terminal ? [date, terminal] : [date];

  await ensureBuyerColumns();
  await ensureXReadingSnapshotColumn();

  const settings = await fetchSettings();

  // Every invoice issued that day, whatever became of it, so the SI series in
  // the journal has no gaps.
  const saleRows = (await query(
    `${SALE_DOCUMENT_SELECT}
      WHERE pt.transaction_type = 'sale' AND pt.is_training = 0 AND st.is_training = 0
        AND DATE(st.created_at) = ?${scope('pt.terminal_id')}
      ORDER BY st.created_at ASC, st.si_number ASC`,
    params
  )) as any[];
  const unique = [...new Map(saleRows.map((r) => [r.id, r])).values()];
  const sales = await hydrateSales(unique);

  const voidRows = unique.length
    ? ((await query(
        `SELECT id, status, void_reason, updated_at FROM sales_transactions WHERE id IN (${marks(unique)})`,
        unique.map((r) => r.id)
      )) as any[]).filter((r) => VOID_STATUSES.includes(String(r.status || '').toLowerCase()))
    : [];
  const voidedById = new Map(voidRows.map((r) => [r.id, r]));

  const salesInvoices: EJInvoice[] = sales.map((sale) => ({
    voided: voidedById.has(sale.id),
    details: {
      // As issued: the quantities sold, not what returns have left.
      ...mapSaleToReceiptDetails({
        ...sale,
        items: sale.items.map((i: any) => ({ ...i, quantity: i.originalQuantity ?? i.quantity })),
      }),
      // The reprint mapper turns "no balance" into 0, which would add a loyalty block.
      pointsBalance: sale.pointsBalance,
      terminalName: sale.terminalName,
    },
  }));

  const voided = sales
    .filter((sale) => voidedById.has(sale.id))
    .map((sale) => {
      const row = voidedById.get(sale.id);
      return { ...sale, voidReason: row.void_reason ?? undefined, printedAt: row.updated_at };
    });

  return {
    settings,
    salesInvoices,
    voided,
    merchandiseCredits: await fetchCredits(params, scope('pt.terminal_id'), settings),
    xReadings: await fetchXReadings(params, scope('x.terminal_id')),
    zReadings: await skipMissingTable(async () =>
      (await loadFiledZReadings(
        ` AND DATE(z.report_date) = ?${scope('z.terminal_id')}`,
        params,
        { name: settings.businessName, address: settings.address },
      )).reverse()
    ),
  };
}

async function fetchSettings(): Promise<any> {
  const [s] = (await query('SELECT * FROM pos_settings LIMIT 1')) as any[];
  return {
    ...supplierFromRow(s),
    businessName: s?.business_name,
    operatedBy: s?.operated_by,
    address: s?.address,
    contactNumber: s?.contact_number,
    email: s?.email,
    tin: s?.tin,
    vatRegistration: s?.vat_registration,
    minNumber: s?.min_number,
    serialNumber: s?.serial_number,
    paperSize: s?.paper_size,
  };
}

/** Return slips and exchange slips, in the order they were issued. */
async function fetchCredits(params: any[], terminalScope: string, settings: any): Promise<EJCredit[]> {
  const returns = (await query(
    `SELECT pt.id, pt.sale_id, pt.mc_number, pt.exchange_group_id, pt.transaction_time, pt.total_amount,
            u.display_name AS cashier, c.name AS customer, st.si_number AS original_si,
            t.min_number AS terminal_min, t.serial_number AS terminal_sn,
            t.permit_no AS terminal_permit_no, t.accreditation_no AS terminal_accreditation_no,
            (SELECT o.order_number FROM pos_transactions o
              WHERE o.sale_id = pt.sale_id AND o.transaction_type = 'sale' LIMIT 1) AS original_order
       FROM pos_transactions pt
       LEFT JOIN sales_transactions st ON pt.sale_id = st.id
       LEFT JOIN users u ON pt.user_id = u.uid
       LEFT JOIN customers c ON st.customer_id = c.id
       LEFT JOIN pos_terminals t ON t.id = pt.terminal_id COLLATE utf8mb4_unicode_ci
      WHERE pt.transaction_type = 'return' AND pt.is_training = 0
        AND DATE(pt.transaction_time) = ?${terminalScope}
      ORDER BY pt.transaction_time ASC`,
    params
  )) as any[];
  if (!returns.length) return [];

  const groups = returns.map((r) => r.exchange_group_id).filter(Boolean);
  const replacements = groups.length
    ? ((await query(
        `SELECT id, exchange_group_id, si_number, total_amount FROM pos_transactions
          WHERE transaction_type = 'sale' AND exchange_group_id IN (${marks(groups)})`,
        groups
      )) as any[])
    : [];

  const ids = [...returns, ...replacements].map((r) => r.id);
  const items = (await query(
    `SELECT pti.pos_transaction_id, pti.product_name, pti.quantity, pti.unit_price, pti.line_total, p.unit_of_measure
       FROM pos_transaction_items pti
       LEFT JOIN products p ON p.id = pti.product_id
      WHERE pti.pos_transaction_id IN (${marks(ids)})
      ORDER BY pti.id ASC`,
    ids
  )) as any[];
  // Return lines are filed negative; the slips print them as quantities given back.
  const linesOf = (id: string) => items
    .filter((i) => i.pos_transaction_id === id)
    .map((i) => ({
      name: i.product_name,
      unitOfMeasure: i.unit_of_measure || undefined,
      quantity: Math.abs(Number(i.quantity)),
      price: Number(i.unit_price),
      total: Math.abs(Number(i.line_total)),
    }));

  return returns.map((r): EJCredit => {
    const at = new Date(r.transaction_time);
    const common = {
      date: at.toISOString(),
      cashierName: r.cashier || 'Cashier',
      customerName: r.customer || 'Walk-in Customer',
      businessSettings: settings,
      originalSiNumber: r.original_si,
      terminalMin: r.terminal_min,
      terminalSerialNumber: r.terminal_sn,
      terminalPermitNo: r.terminal_permit_no,
      terminalAccreditationNo: r.terminal_accreditation_no,
    };
    const returned = linesOf(r.id);
    const returnTotal = Math.abs(Number(r.total_amount));
    const replacement = r.exchange_group_id
      ? replacements.find((s) => s.exchange_group_id === r.exchange_group_id)
      : undefined;

    if (replacement) {
      const newTotal = Number(replacement.total_amount);
      const none = { name: '', quantity: 0, price: 0, total: 0 };
      return {
        kind: 'exchange', at,
        data: {
          ...common,
          mcNumber: r.mc_number,
          siNumber: replacement.si_number,
          returnedItem: returned[0] ?? none,
          newItem: linesOf(replacement.id)[0] ?? none,
          balance: Math.round((newTotal - returnTotal) * 100) / 100,
        },
      };
    }

    const expiry = new Date(at);
    expiry.setDate(expiry.getDate() + 30);
    return {
      kind: 'credit', at,
      data: {
        ...common,
        // Rows from before MC numbering have no number of their own.
        creditSlipId: r.mc_number || r.id,
        originalSoNumber: String(r.original_order || r.sale_id),
        expiryDate: expiry.toISOString(),
        items: returned,
        totalAmount: returnTotal,
      },
    };
  });
}

/** Filed X-readings, by the day they were filed. */
async function fetchXReadings(params: any[], terminalScope: string): Promise<EJXReading[]> {
  return skipMissingTable(async () => {
    const rows = (await query(
      `SELECT x.*, t.name AS terminal_name, t.min_number AS terminal_min, t.serial_number AS terminal_sn,
              t.permit_no AS terminal_permit_no, t.accreditation_no AS terminal_accreditation_no
         FROM x_readings x
         -- Installs differ in collation between these two tables.
         LEFT JOIN pos_terminals t ON t.id = x.terminal_id COLLATE utf8mb4_unicode_ci
        WHERE DATE(x.created_at) = ?${terminalScope}
        ORDER BY x.created_at ASC, x.id ASC`,
      params
    )) as any[];

    return rows.map((row): EJXReading => {
      const terminal = {
        terminalName: row.terminal_name || undefined,
        min: row.terminal_min || '',
        sn: row.terminal_sn || '',
        permitNo: row.terminal_permit_no || '',
        accreditationNo: row.terminal_accreditation_no || '',
      };
      const snapshot = parseJson(row.reading_data);
      if (snapshot) return { partial: false, data: { ...terminal, ...snapshot } };

      return {
        partial: true,
        data: {
          ...terminal,
          reportDate: row.report_date,
          shiftStart: row.shift_start,
          shiftEnd: row.shift_end,
          cashierName: row.cashier_name,
          paymentMethods: (parseJson(row.payment_methods) || []).map((p: any) => ({ name: String(p.name), amount: Number(p.amount) })),
          startingCash: Number(row.starting_cash || 0),
          cashInDrawer: Number(row.cash_in_drawer || 0),
          minSaleId: row.min_sale_id,
          maxSaleId: row.max_sale_id,
          minSaleOrId: row.min_sale_or_id,
          maxSaleOrId: row.max_sale_or_id,
          voidAmount: Number(row.void_amount || 0),
          returns: Number(row.returns || 0),
          cashDenominations: [],
        },
      };
    });
  });
}

function parseJson(value: unknown): any {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

// Older installs may never have filed a reading, so the table may not exist.
// Any other failure must surface: an empty file would claim there were none.
async function skipMissingTable<T>(read: () => Promise<T[]>): Promise<T[]> {
  try {
    return await read();
  } catch (error: any) {
    if (error?.code === 'ER_NO_SUCH_TABLE') return [];
    throw error;
  }
}
