'use server';

import type { PoolConnection } from 'mysql2/promise';
import { query, withTransaction } from '@/lib/mysql';
import { allocateSupplierPaymentNumber, getNextSupplierPaymentNumber } from '@/lib/next-references';
import { revalidatePath } from 'next/cache';

export type AgingBucket = 'current' | '1-30' | '31-60' | '61-90' | '90+';

export type SupplierWithBalance = {
  id: string;
  name: string;
  contactNumber?: string;
  telephone?: string;
  mobilePhone?: string;
  email?: string;
  address?: string;
  company?: string;
  tin?: string;
  paymentTerms?: string;
  markupPercentage?: number;
  totalPurchases: number;
  totalPayments: number;
  totalCreditMemos: number;
  balance: number;
  /** Earliest due_date among unpaid POs (falls back to PO date for pre-migration rows) */
  earliestDueDate?: string;
  /** Positive = days overdue, 0 = due today, negative = days until due */
  daysOverdue?: number;
  agingBucket?: AgingBucket;
  orderSchedule?: string;
};

export type SupplierCreditMemoReason =
  | 'Goods Return'
  | 'Price Adjustment'
  | 'Short Delivery'
  | 'Quality Issue'
  | 'Other';

export type SupplierCreditMemo = {
  id: string;
  supplierId: string;
  purchaseOrderId?: string;
  amount: number;
  date: string;
  reason: SupplierCreditMemoReason;
  reference?: string;
  notes?: string;
};

export type SupplierFilters = {
  paymentTerms?: string;
  orderSchedule?: string;
  company?: string;
  hasBalance?: boolean;
  minBalance?: number;
  maxBalance?: number;
};

export async function getSuppliersWithBalance(search?: string, filters?: SupplierFilters): Promise<SupplierWithBalance[]> {
  try {
    let sql = `
      SELECT
        s.*,
        COALESCE(SUM(po.total), 0)           as total_purchases,
        COALESCE(pay.total_payments, 0)       as total_payments,
        COALESCE(cm.total_credit_memos, 0)    as total_credit_memos,
        MIN(CASE WHEN po.status != 'Paid' AND po.total > COALESCE(po.paid_amount, 0)
            THEN COALESCE(po.due_date, DATE(po.date)) END) as earliest_due_date
      FROM suppliers s
      LEFT JOIN purchase_orders po ON s.id = po.supplier_id AND po.status != 'Cancelled'
      LEFT JOIN (
        SELECT supplier_id, SUM(amount) as total_payments
        FROM supplier_payments
        GROUP BY supplier_id
      ) pay ON s.id = pay.supplier_id
      LEFT JOIN (
        SELECT supplier_id, SUM(amount) as total_credit_memos
        FROM supplier_credit_memos
        GROUP BY supplier_id
      ) cm ON s.id = cm.supplier_id
      WHERE 1=1
    `;
    
    const params: any[] = [];

    if (search) {
      sql += ` AND (s.name LIKE ? OR s.company LIKE ?)`;
      params.push(`%${search}%`, `%${search}%`);
    }

    if (filters?.paymentTerms) {
      sql += ` AND s.payment_terms = ?`;
      params.push(filters.paymentTerms);
    }

    if (filters?.orderSchedule) {
      sql += ` AND s.order_schedule LIKE ?`;
      params.push(`%${filters.orderSchedule}%`);
    }

    if (filters?.company) {
      sql += ` AND s.company LIKE ?`;
      params.push(`%${filters.company}%`);
    }

    sql += ` GROUP BY s.id`;

    // Filter by balance if requested (balance = purchases - payments - credit_memos)
    if (filters?.hasBalance || filters?.minBalance !== undefined || filters?.maxBalance !== undefined) {
        sql = `SELECT * FROM (${sql}) as t WHERE 1=1`;
        if (filters.hasBalance) {
            sql += ` AND (total_purchases - total_payments - total_credit_memos) > 0`;
        }
        if (filters.minBalance !== undefined) {
            sql += ` AND (total_purchases - total_payments - total_credit_memos) >= ?`;
            params.push(filters.minBalance);
        }
        if (filters.maxBalance !== undefined) {
            sql += ` AND (total_purchases - total_payments - total_credit_memos) <= ?`;
            params.push(filters.maxBalance);
        }
    }

    sql += ` ORDER BY name ASC`;

    const rows = await query(sql, params);

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const MS_PER_DAY = 24 * 60 * 60 * 1000;

    return rows.map((row: any) => {
      const totalPurchases = parseFloat(row.total_purchases);
      const totalPayments = parseFloat(row.total_payments);
      const totalCreditMemos = parseFloat(row.total_credit_memos || '0');

      // Normalise the date value MySQL returns (Date object or string)
      const rawDue = row.earliest_due_date;
      let earliestDueDate: string | undefined;
      if (rawDue) {
        earliestDueDate = rawDue instanceof Date
          ? rawDue.toISOString().slice(0, 10)
          : String(rawDue).slice(0, 10);
      }

      let daysOverdue: number | undefined;
      let agingBucket: AgingBucket | undefined;
      if (earliestDueDate) {
        const dueMs = new Date(earliestDueDate + 'T00:00:00').getTime();
        daysOverdue = Math.floor((today.getTime() - dueMs) / MS_PER_DAY);
        if (daysOverdue <= 0) agingBucket = 'current';
        else if (daysOverdue <= 30) agingBucket = '1-30';
        else if (daysOverdue <= 60) agingBucket = '31-60';
        else if (daysOverdue <= 90) agingBucket = '61-90';
        else agingBucket = '90+';
      }

      return {
        id: row.id,
        name: row.name,
        contactNumber: row.contact_number,
        telephone: row.telephone,
        mobilePhone: row.mobile_phone,
        email: row.email,
        address: row.address,
        company: row.company,
        tin: row.tin,
        paymentTerms: row.payment_terms,
        markupPercentage: row.markup_percentage ? parseFloat(row.markup_percentage) : undefined,
        totalPurchases,
        totalPayments,
        totalCreditMemos,
        balance: totalPurchases - totalPayments - totalCreditMemos,
        earliestDueDate,
        daysOverdue,
        agingBucket,
        orderSchedule: row.order_schedule,
      };
    });
  } catch (error) {
    console.error('Error fetching suppliers with balance:', error);
    return [];
  }
}


export async function previewSupplierPaymentNumber(): Promise<string> {
  try {
    return await getNextSupplierPaymentNumber();
  } catch (error) {
    console.error('Error fetching next supplier payment number:', error);
    return '';
  }
}

/** Same order as the Make Payment dialog's Auto-Allocate. Any excess stays as advance credit. */
async function allocateOldestFirst(connection: PoolConnection, supplierId: string, amount: number) {
  // Locked so two payments cannot both settle the same balance.
  const [rows]: any = await connection.query(
    `SELECT id, total - COALESCE(paid_amount, 0) AS balance
     FROM purchase_orders
     WHERE supplier_id = ? AND status NOT IN ('Cancelled', 'Paid') AND total > COALESCE(paid_amount, 0)
     ORDER BY COALESCE(due_date, date), created_at, id
     FOR UPDATE`,
    [supplierId],
  );

  // In centavos, so repeated subtraction leaves no float residue.
  let remaining = Math.round(amount * 100);
  const allocations: { purchaseOrderId: string; amount: number }[] = [];
  for (const row of rows) {
    if (remaining <= 0) break;
    const share = Math.min(remaining, Math.round(Number(row.balance) * 100));
    allocations.push({ purchaseOrderId: row.id, amount: share / 100 });
    remaining -= share;
  }
  return allocations;
}

export async function addSupplierPayment(data: {
  supplierId: string;
  amount: number;
  date: string;
  paymentMethod: string;
  reference?: string;
  notes?: string;
  /** 'oldest-first' spreads the amount over the supplier's unpaid POs, earliest due first. */
  allocations?: { purchaseOrderId: string; amount: number }[] | 'oldest-first';
}) {
  try {
    const paymentId = `sp_${Date.now()}`;
    
    // Everything runs on this one connection. query() takes a new pooled
    // connection per call, so a transaction cannot be built from it.
    const { paymentNumber, allocations } = await withTransaction(async (connection) => {
      const number = await allocateSupplierPaymentNumber(connection);
      const allocations = data.allocations === 'oldest-first'
        ? await allocateOldestFirst(connection, data.supplierId, data.amount)
        : data.allocations ?? [];

      await connection.query(
        `INSERT INTO supplier_payments (
          id, payment_number, supplier_id, amount, date, payment_method, reference, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          paymentId,
          number,
          data.supplierId,
          data.amount,
          data.date,
          data.paymentMethod,
          data.reference || null,
          data.notes || null,
        ],
      );

      for (const allocation of allocations) {
        const allocId = `spa_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;

        // Link payment to PO
        await connection.query(
          `INSERT INTO purchase_order_payments (id, supplier_payment_id, purchase_order_id, amount)
           VALUES (?, ?, ?, ?)`,
          [allocId, paymentId, allocation.purchaseOrderId, allocation.amount],
        );

        // Update PO paid_amount and status
        await connection.query(
          'UPDATE purchase_orders SET paid_amount = paid_amount + ? WHERE id = ?',
          [allocation.amount, allocation.purchaseOrderId],
        );
        const [poRows]: any = await connection.query(
          'SELECT total, paid_amount, status FROM purchase_orders WHERE id = ?',
          [allocation.purchaseOrderId],
        );
        const po = poRows[0];
        // DECIMAL columns arrive as strings, which would compare as text.
        const paid = Number(po?.paid_amount ?? 0);
        // An order still awaiting approval keeps its status: 'Paid' would let it
        // be received without ever being approved.
        if (po && paid > 0 && po.status !== 'Pending') {
          await connection.query('UPDATE purchase_orders SET status = ? WHERE id = ?', [
            paid >= Number(po.total) ? 'Paid' : 'Partially Paid',
            allocation.purchaseOrderId,
          ]);
        }
      }

      return { paymentNumber: number, allocations };
    });

    // Sync to external accounting API (non-blocking) - simplified for brevity here
    // ... preserved existing sync logic ...
    try {
      const { getExternalApiConfig } = await import('@/lib/external-api-config');
      const { syncPaymentTransaction, syncAccountsPayable } = await import('@/lib/services/external-accounting-api');
      
      const apiConfig = await getExternalApiConfig();
      if (apiConfig.enabled) {
        const supplierQuery = await query('SELECT name FROM suppliers WHERE id = ?', [data.supplierId]);
        const supplierName = supplierQuery[0]?.name || '';

        const paymentData = {
          id: paymentId,
          supplierId: data.supplierId,
          supplierName,
          amount: data.amount,
          date: data.date,
          paymentMethod: data.paymentMethod,
          reference: data.reference,
          notes: data.notes,
          allocations
        };

        syncPaymentTransaction(paymentId, paymentData, apiConfig).catch(err => {
          console.error('External API payment sync failed (non-blocking):', err);
        });

        syncAccountsPayable(data.supplierId, apiConfig).catch(err => {
          console.error('External API accounts payable sync failed (non-blocking):', err);
        });
      }
    } catch (error) {
      console.error('Error triggering external API sync:', error);
    }

    revalidatePath('/suppliers/balance');
    revalidatePath('/purchases/suppliers');
    return { success: true, message: 'Payment recorded successfully', paymentNumber };
  } catch (error) {
    console.error('Error recording supplier payment:', error);
    return { success: false, message: 'Failed to record payment' };
  }
}

export async function getUnpaidPurchaseOrders(supplierId: string) {
  try {
    const sql = `
      SELECT
        id,
        date,
        due_date,
        total,
        COALESCE(paid_amount, 0) as paid_amount,
        (total - COALESCE(paid_amount, 0)) as balance,
        status,
        reference_number
      FROM purchase_orders
      WHERE supplier_id = ?
      AND status != 'Cancelled'
      AND status != 'Paid'
      AND total > COALESCE(paid_amount, 0)
      ORDER BY COALESCE(due_date, date) ASC
    `;

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const rows = await query(sql, [supplierId]);
    return rows.map((row: any) => {
      const rawDue = row.due_date;
      const dueDate = rawDue
        ? (rawDue instanceof Date ? rawDue.toISOString().slice(0, 10) : String(rawDue).slice(0, 10))
        : null;
      const isOverdue = dueDate ? new Date(dueDate + 'T00:00:00') < today : false;
      return {
        id: row.id,
        date: row.date,
        dueDate,
        isOverdue,
        total: parseFloat(row.total),
        paidAmount: parseFloat(row.paid_amount),
        balance: parseFloat(row.balance),
        status: row.status,
        referenceNumber: row.reference_number,
      };
    });
  } catch (error) {
    console.error('Error fetching unpaid POs:', error);
    return [];
  }
}

export async function getSupplierPayments(options: {
  searchTerm?: string;
  page?: number;
  limit?: number;
  from?: string;
  to?: string;
  paymentMethod?: string;
} = {}) {
  try {
    const { searchTerm, page = 1, limit = 10, from, to, paymentMethod } = options;
    const offset = (page - 1) * limit;

    let sql = `
      SELECT 
        sp.*,
        s.name as supplier_name
      FROM supplier_payments sp
      JOIN suppliers s ON sp.supplier_id = s.id
      WHERE 1=1
    `;
    
    const params: any[] = [];

    if (searchTerm) {
      sql += ` AND (s.name LIKE ? OR sp.reference LIKE ? OR sp.payment_number LIKE ?)`;
      params.push(`%${searchTerm}%`, `%${searchTerm}%`, `%${searchTerm}%`);
    }

    if (from) {
      sql += ` AND sp.date >= ?`;
      params.push(from);
    }

    if (to) {
      sql += ` AND sp.date <= ?`;
      params.push(to);
    }

    if (paymentMethod && paymentMethod !== 'All') {
      sql += ` AND sp.payment_method = ?`;
      params.push(paymentMethod);
    }

    // Get total count
    const countSql = `SELECT COUNT(*) as total FROM (${sql}) as sub`;
    const countResult: any = await query(countSql, params);
    const total = countResult[0]?.total || 0;

    sql += ` ORDER BY sp.date DESC, sp.created_at DESC LIMIT ? OFFSET ?`;
    params.push(limit, offset);

    const payments = await query(sql, params);

    const data = payments.map((p: any) => ({
      id: p.id,
      paymentNumber: p.payment_number,
      supplierId: p.supplier_id,
      supplierName: p.supplier_name,
      amount: parseFloat(p.amount),
      date: p.date,
      paymentMethod: p.payment_method,
      reference: p.reference,
      notes: p.notes,
      createdAt: p.created_at
    }));

    return {
      success: true,
      data,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit)
      }
    };
  } catch (error) {
    console.error('Error fetching supplier payments:', error);
    return { success: false, data: [], error: 'Failed to fetch payments' };
  }
}

export type SupplierTransaction = {
  id: string;
  type: 'PURCHASE' | 'PAYMENT' | 'CREDIT_MEMO';
  date: string;
  /** Payment due date (PO transactions only) */
  dueDate?: string;
  reference?: string;
  description: string;
  amount: number;
  status?: string;
  paidAmount?: number;
  balance?: number;
  /** Running accounts-payable balance after this transaction */
  runningBalance?: number;
  payments?: {
    id: string;
    date: string;
    amount: number;
    reference?: string;
    paymentMethod: string;
  }[];
};

export async function getSupplierTransactions(supplierId: string): Promise<SupplierTransaction[]> {
  try {
    // 1. Fetch all Purchase Orders for this supplier (ASC for running-balance computation)
    const purchasesSql = `
      SELECT
        id,
        date,
        due_date,
        total as amount,
        paid_amount,
        status,
        reference_number
      FROM purchase_orders
      WHERE supplier_id = ? AND status != 'Cancelled'
      ORDER BY date ASC
    `;
    const purchases = await query(purchasesSql, [supplierId]);

    // 2. Fetch all payment allocations for these POs
    const allocationsSql = `
      SELECT 
        pop.purchase_order_id,
        sp.id,
        sp.date,
        pop.amount,
        CONCAT_WS(' / ', sp.payment_number, NULLIF(sp.reference, '')) as reference,
        sp.payment_method
      FROM purchase_order_payments pop
      JOIN supplier_payments sp ON pop.supplier_payment_id = sp.id
      WHERE sp.supplier_id = ?
      ORDER BY sp.date DESC
    `;
    const allocations = await query(allocationsSql, [supplierId]);

    // 3. Fetch all payments to find unallocated ones
    const allPaymentsSql = `
      SELECT
        id,
        date,
        amount,
        payment_method,
        CONCAT_WS(' / ', payment_number, NULLIF(reference, '')) as reference
      FROM supplier_payments
      WHERE supplier_id = ?
      ORDER BY date DESC
    `;
    const allPayments = await query(allPaymentsSql, [supplierId]);

    // 3b. Fetch credit memos (goods returns / price adjustments)
    const creditMemosSql = `
      SELECT
        id,
        date,
        amount,
        reason,
        reference,
        notes,
        purchase_order_id
      FROM supplier_credit_memos
      WHERE supplier_id = ?
      ORDER BY date ASC
    `;
    const creditMemos = await query(creditMemosSql, [supplierId]);

    // 4. Build flat event list to compute running AP balance chronologically
    // DEBIT = PO (we owe more), CREDIT = payment or credit memo (we owe less)
    type BalanceEvent = { date: string; id: string; isDebit: boolean; amount: number };
    const balanceEvents: BalanceEvent[] = [];
    for (const po of purchases) {
      balanceEvents.push({ date: po.date, id: po.id, isDebit: true, amount: parseFloat(po.amount) });
    }
    for (const payment of allPayments) {
      balanceEvents.push({ date: payment.date, id: payment.id, isDebit: false, amount: parseFloat(payment.amount) });
    }
    for (const cm of creditMemos) {
      balanceEvents.push({ date: cm.date, id: cm.id, isDebit: false, amount: parseFloat(cm.amount) });
    }
    balanceEvents.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

    const runningBalanceMap = new Map<string, number>();
    let runningBal = 0;
    for (const ev of balanceEvents) {
      runningBal += ev.isDebit ? ev.amount : -ev.amount;
      runningBalanceMap.set(ev.id, runningBal);
    }

    // Map allocations to POs
    const transactions: SupplierTransaction[] = purchases.map((po: any) => {
      const rawDue = po.due_date;
      const dueDate = rawDue
        ? (rawDue instanceof Date ? rawDue.toISOString().slice(0, 10) : String(rawDue).slice(0, 10))
        : undefined;

      const poAllocations = allocations
        .filter((alloc: any) => alloc.purchase_order_id === po.id)
        .map((alloc: any) => ({
          id: alloc.id,
          date: alloc.date,
          amount: parseFloat(alloc.amount),
          reference: alloc.reference,
          paymentMethod: alloc.payment_method,
        }));

      return {
        id: po.id,
        type: 'PURCHASE' as const,
        date: po.date,
        dueDate,
        amount: parseFloat(po.amount),
        description: po.reference_number ? `PO #${po.reference_number}` : 'Purchase Order',
        status: po.status,
        reference: po.reference_number || po.id,
        paidAmount: parseFloat(po.paid_amount),
        balance: parseFloat(po.amount) - parseFloat(po.paid_amount),
        runningBalance: runningBalanceMap.get(po.id),
        payments: poAllocations,
      };
    });

    // 5. Find payments that are NOT fully allocated
    const unallocatedPayments: SupplierTransaction[] = [];

    for (const payment of allPayments) {
      const paymentAllocations = allocations.filter((alloc: any) => alloc.id === payment.id);
      const allocatedTotal = paymentAllocations.reduce((sum: number, alloc: any) => sum + parseFloat(alloc.amount), 0);
      const unallocatedAmount = parseFloat(payment.amount) - allocatedTotal;

      if (unallocatedAmount > 0.01) {
        unallocatedPayments.push({
          id: payment.id,
          type: 'PAYMENT' as const,
          date: payment.date,
          amount: parseFloat(payment.amount),
          description: `Payment - ${payment.payment_method} (Unallocated: ₱${unallocatedAmount.toLocaleString()})`,
          reference: payment.reference,
          paidAmount: allocatedTotal,
          balance: unallocatedAmount,
          runningBalance: runningBalanceMap.get(payment.id),
        });
      } else if (paymentAllocations.length === 0) {
        unallocatedPayments.push({
          id: payment.id,
          type: 'PAYMENT' as const,
          date: payment.date,
          amount: parseFloat(payment.amount),
          description: `Payment - ${payment.payment_method} (Unallocated)`,
          reference: payment.reference,
          balance: parseFloat(payment.amount),
          runningBalance: runningBalanceMap.get(payment.id),
        });
      }
    }

    // 6. Map credit memos as CREDIT_MEMO transactions
    const creditMemoTxns: SupplierTransaction[] = creditMemos.map((cm: any) => ({
      id: cm.id,
      type: 'CREDIT_MEMO' as const,
      date: cm.date instanceof Date ? cm.date.toISOString().slice(0, 10) : String(cm.date).slice(0, 10),
      amount: parseFloat(cm.amount),
      description: `Credit Memo — ${cm.reason}${cm.purchase_order_id ? ` (linked to PO)` : ''}`,
      reference: cm.reference,
      runningBalance: runningBalanceMap.get(cm.id),
    }));

    // Combine and sort newest-first for display
    const result = [...transactions, ...unallocatedPayments, ...creditMemoTxns];
    return result.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  } catch (error) {
    console.error('Error fetching supplier transactions:', error);
    return [];
  }
}

// ---------------------------------------------------------------------------
// Credit Memos
// ---------------------------------------------------------------------------

export async function addSupplierCreditMemo(data: {
  supplierId: string;
  purchaseOrderId?: string;
  amount: number;
  date: string;
  reason: SupplierCreditMemoReason;
  reference?: string;
  notes?: string;
}) {
  try {
    const id = `scm_${Date.now()}`;
    await query(
      `INSERT INTO supplier_credit_memos
         (id, supplier_id, purchase_order_id, amount, date, reason, reference, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        data.supplierId,
        data.purchaseOrderId || null,
        data.amount,
        data.date,
        data.reason,
        data.reference || null,
        data.notes || null,
      ],
    );
    revalidatePath('/suppliers/balance');
    return { success: true, id };
  } catch (error) {
    console.error('Error adding credit memo:', error);
    return { success: false, message: 'Failed to record credit memo' };
  }
}

export async function getSupplierAllPOs(supplierId: string) {
  try {
    const rows = await query(
      `SELECT id, reference_number, date, total, status
       FROM purchase_orders
       WHERE supplier_id = ? AND status != 'Cancelled'
       ORDER BY date DESC`,
      [supplierId],
    );
    return rows.map((r: any) => ({
      id: r.id,
      referenceNumber: r.reference_number,
      date: r.date,
      total: parseFloat(r.total),
      status: r.status,
    }));
  } catch (error) {
    console.error('Error fetching supplier POs:', error);
    return [];
  }
}

// ---------------------------------------------------------------------------
// Advance Credit
// ---------------------------------------------------------------------------

export async function getSupplierAdvanceCredit(supplierId: string): Promise<number> {
  try {
    const rows = await query(
      // Two separate sums: joining them counted a payment once per PO it paid.
      `SELECT
         (SELECT COALESCE(SUM(amount), 0) FROM supplier_payments WHERE supplier_id = ?)
         - (SELECT COALESCE(SUM(pop.amount), 0)
            FROM purchase_order_payments pop
            JOIN supplier_payments sp ON sp.id = pop.supplier_payment_id
            WHERE sp.supplier_id = ?) as advance_credit`,
      [supplierId, supplierId],
    );
    return Math.max(0, parseFloat(rows[0]?.advance_credit ?? '0'));
  } catch (error) {
    console.error('Error fetching advance credit:', error);
    return 0;
  }
}
