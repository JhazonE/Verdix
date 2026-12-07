import { supplierFromRow } from '@/lib/supplier-footer';
import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/mysql';
import { format, startOfDay } from 'date-fns';
import { readingTotals } from '@/lib/reading-totals';
import { returnOnLiveSaleSql, merchandiseCreditSlipSql, slipHeldOutOfDrawer } from '@/lib/pos/return-scope';

const safeParseFloat = (val: any): number => {
    if (val === null || val === undefined) return 0;
    const n = parseFloat(val);
    return isNaN(n) ? 0 : n;
}

const safeInt = (val: any): number => {
    if (val === null || val === undefined) return 0;
    if (typeof val === 'bigint') return Number(val);
    const n = parseInt(val);
    return isNaN(n) ? 0 : n;
}

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const terminalId = searchParams.get('terminalId');
    
    if (!terminalId) {
        return NextResponse.json({ success: false, error: 'Terminal ID is required' }, { status: 400 });
    }

    const isAllTerminals = terminalId === 'all';

    // ─── OVERALL READING ─────────────────────────────────────────────────────
    // Shows transactions for the selected date range or current day (midnight → now)
    // for the selected terminal. This is a full reading regardless of Z-readings.
    // ─────────────────────────────────────────────────────────────────────────

    const startDateParam = searchParams.get('startDate');
    const endDateParam = searchParams.get('endDate');

    const startDate = startDateParam ? (startDateParam.includes(':') ? startDateParam : `${startDateParam} 00:00:00`) : format(startOfDay(new Date()), 'yyyy-MM-dd HH:mm:ss');
    const endDate   = endDateParam ? (endDateParam.includes(':') ? endDateParam : `${endDateParam} 23:59:59`) : format(new Date(), 'yyyy-MM-dd HH:mm:ss');

    // Build terminal condition
    let terminalCondition = '';
    const terminalParams: any[] = [];
    if (!isAllTerminals) {
        terminalCondition = ' AND pt.terminal_id = ?';
        terminalParams.push(terminalId);
    }

    const shiftId = searchParams.get('shiftId');
    
    // Date conditions or Shift condition
    let dateCondition = ' AND st.created_at >= ? AND st.created_at <= ?';
    let ptDateCondition = ' AND pt.created_at >= ? AND pt.created_at <= ?';
    let dateParams = [startDate, endDate];

    if (shiftId) {
        dateCondition = ' AND pt.shift_id = ?';
        ptDateCondition = ' AND pt.shift_id = ?';
        dateParams = [shiftId];
    }

    // Combined params for queries that join sales_transactions + pos_transactions
    const allParams = [...terminalParams, ...dateParams];

    // ── 1. Overall totals (completed sales + adjustments) ────────────────────
    const totalsSql = `
        SELECT 
            SUM(CASE WHEN st.status NOT IN ('Void', 'Voided', 'Cancelled', 'Returned') THEN st.total ELSE 0 END) as net_sales,
            COUNT(CASE WHEN st.status NOT IN ('Void', 'Voided', 'Cancelled', 'Returned') THEN 1 ELSE NULL END) as transaction_count,
            SUM(CASE WHEN st.status NOT IN ('Void', 'Voided', 'Cancelled', 'Returned') THEN pt.discount_amount ELSE 0 END) as completed_discounts,
            SUM(pt.discount_amount) as total_discounts_all
        FROM sales_transactions st
        -- transaction_type is constrained because a partly-returned sale has
        -- TWO pos_transactions rows for one sale_id ('sale' and 'return').
        -- Without it this join emits that sale twice, and since st.total is the
        -- whole original sale it was ADDED twice: live data reported 14,600.00
        -- where real sales were 13,575.00, and transaction_count was 11 for 10
        -- sales. The refund is accounted for separately by returnsSql below,
        -- from the return row's own total_amount.
        JOIN pos_transactions pt ON st.id = pt.sale_id AND pt.transaction_type = 'sale'
        WHERE pt.is_training = 0
        ${terminalCondition}
        ${dateCondition}
    `;
    const [overallTotals] = await query(totalsSql, allParams) as any[];

    // ── 2. Terminal breakdown ─────────────────────────────────────────────────
    let shiftCondition = '';
    const breakdownParams = [...allParams];
    if (!isAllTerminals && !shiftId) {
        shiftCondition = ` AND pt.shift_id = (SELECT id FROM shifts WHERE terminal_id = ? ORDER BY start_time DESC LIMIT 1)`;
        breakdownParams.push(terminalId);
    }

    const terminalBreakdownSql = `
        SELECT 
            pt.terminal_id,
            t.name as terminal_name,
            SUM(st.total) as net_sales,
            COUNT(*) as transaction_count
        FROM sales_transactions st
        -- Constrained for the same reason as the totals query above. Here the
        -- fan-out would also MISATTRIBUTE: the return row carries its own
        -- terminal_id, so a refund processed at another till would credit that
        -- till with the original sale's full total.
        JOIN pos_transactions pt ON st.id = pt.sale_id AND pt.transaction_type = 'sale'
        LEFT JOIN pos_terminals t ON pt.terminal_id = t.id
        WHERE st.status NOT IN ('Void', 'Voided', 'Cancelled', 'Returned')
        AND pt.is_training = 0
        ${terminalCondition}
        ${dateCondition}
        ${shiftCondition}
        GROUP BY pt.terminal_id, t.name
    `;
    const terminalResults = await query(terminalBreakdownSql, breakdownParams) as any[];

    // ── 3. Cashier breakdown ──────────────────────────────────────────────────
    const cashierBreakdownSql = `
        SELECT 
            u.display_name as cashier_name,
            u.uid as cashier_id,
            SUM(st.total) as net_sales,
            COUNT(*) as transaction_count
        FROM sales_transactions st
        -- Same constraint, same two reasons: without it a partly-returned sale
        -- is counted twice, and credited to whoever processed the REFUND as
        -- well as to the cashier who made the sale.
        JOIN pos_transactions pt ON st.id = pt.sale_id AND pt.transaction_type = 'sale'
        LEFT JOIN users u ON pt.user_id = u.uid
        WHERE st.status NOT IN ('Void', 'Voided', 'Cancelled', 'Returned')
        AND pt.is_training = 0
        ${terminalCondition}
        ${dateCondition}
        ${shiftCondition}
        GROUP BY u.uid, u.display_name
    `;
    const cashiers = await query(cashierBreakdownSql, breakdownParams) as any[];

    // The two breakdowns above are SALES per till / per cashier. The overall
    // net is sales less returns, so each breakdown must give back the refunds
    // too or its rows add up to more than the figure printed above them (700
    // against a net of 500 once a Merchandise Credit was issued). A refund is
    // charged to the till and the cashier that GAVE it — the return row carries
    // its own terminal_id and user_id, which need not be the sale's. Same
    // window and shift scope as the breakdowns themselves, and returns on a
    // sale that was later voided are skipped like everywhere else.
    const returnsBreakdownWhere = `
        WHERE pt.transaction_type = 'return'
        ${returnOnLiveSaleSql('pt')}
        AND pt.is_training = 0
        ${terminalCondition}
        ${ptDateCondition}
        ${shiftCondition}`;
    const terminalReturns = await query(
        `SELECT pt.terminal_id, t.name AS terminal_name, ABS(COALESCE(SUM(pt.total_amount), 0)) AS returns_total
           FROM pos_transactions pt
           LEFT JOIN pos_terminals t ON pt.terminal_id = t.id
           ${returnsBreakdownWhere}
          GROUP BY pt.terminal_id, t.name`,
        breakdownParams
    ) as any[];
    const cashierReturns = await query(
        `SELECT u.display_name AS cashier_name, u.uid AS cashier_id, ABS(COALESCE(SUM(pt.total_amount), 0)) AS returns_total
           FROM pos_transactions pt
           LEFT JOIN users u ON pt.user_id = u.uid
           ${returnsBreakdownWhere}
          GROUP BY u.uid, u.display_name`,
        breakdownParams
    ) as any[];
    const netOfReturns = (rows: any[], refunds: any[], same: (a: any, b: any) => boolean) => {
        for (const r of refunds) {
            const refund = parseFloat(r.returns_total) || 0;
            if (refund === 0) continue;
            const row = rows.find((x) => same(x, r));
            if (row) row.net_sales = Math.round(((parseFloat(row.net_sales) || 0) - refund) * 100) / 100;
            else rows.push({ ...r, net_sales: -refund, transaction_count: 0 });
        }
    };
    netOfReturns(terminalResults, terminalReturns, (a, b) => a.terminal_id === b.terminal_id);
    netOfReturns(cashiers, cashierReturns, (a, b) => a.cashier_id === b.cashier_id);

    // ── 4. Payment method breakdown ───────────────────────────────────────────
    // st.payment_method collapses split-tender sales (part Cash + part GCash,
    // etc.) to the literal string 'MULTIPLE' — see use-tender.ts. The real
    // per-method split lives in payment_details (one row per tender). Prefer
    // that; fall back to st.payment_method only for sales with no
    // payment_details rows at all, so no sale is silently dropped.
    const paymentSql = `
        SELECT payment_method, SUM(amount) as amount FROM (
            SELECT pd.payment_method as payment_method, SUM(pd.amount_tendered - pd.change_given) as amount
            FROM sales_transactions st
            JOIN pos_transactions pt ON st.id = pt.sale_id AND pt.transaction_type = 'sale'
            JOIN payment_details pd ON pd.transaction_id = pt.id
            WHERE st.status NOT IN ('Void', 'Voided', 'Cancelled', 'Returned')
            AND pt.is_training = 0
            ${terminalCondition}
            ${dateCondition}
            GROUP BY pd.payment_method

            UNION ALL

            SELECT st.payment_method as payment_method, SUM(st.total) as amount
            FROM sales_transactions st
            -- Constrained like the queries above: this leg sums st.total, so a
            -- partly-returned sale would be added twice. (The payment_details
            -- leg above is already safe — it joins pd on pt.id, so each row
            -- brings only its own tender lines.)
            JOIN pos_transactions pt ON st.id = pt.sale_id AND pt.transaction_type = 'sale'
            WHERE st.status NOT IN ('Void', 'Voided', 'Cancelled', 'Returned')
            AND pt.is_training = 0
            AND NOT EXISTS (SELECT 1 FROM payment_details pd WHERE pd.transaction_id = pt.id)
            ${terminalCondition}
            ${dateCondition}
            GROUP BY st.payment_method
        ) combined
        GROUP BY payment_method
    `;
    const paymentResults = await query(paymentSql, [...allParams, ...allParams]) as any[];

    // ── 5. Discount summary ───────────────────────────────────────────────────
    // Only include rows that actually have a discount amount applied (> 0)
    const discountSummarySql = `
        SELECT 
            COALESCE(pti.discount_type, 'percent') as discount_type,
            SUM(pti.discount_amount) as total_amount,
            COUNT(DISTINCT pt.id) as txn_count,
            COUNT(pti.id) as item_count
        FROM pos_transaction_items pti
        JOIN pos_transactions pt ON pti.pos_transaction_id = pt.id
        JOIN sales_transactions st ON pt.sale_id = st.id
        WHERE st.status NOT IN ('Void', 'Voided', 'Cancelled', 'Returned')
        AND pt.is_training = 0
        AND pti.discount_amount > 0
        ${terminalCondition}
        ${ptDateCondition}
        GROUP BY pti.discount_type
        HAVING SUM(pti.discount_amount) > 0
        ORDER BY SUM(pti.discount_amount) DESC
    `;
    const discountSummaryResults = await query(discountSummarySql, allParams) as any[];

    // ── 6. VAT breakdown ──────────────────────────────────────────────────────
    const vatAdjustmentSql = `
        SELECT 
            COALESCE(pti.tax_type, 'VAT') as tax_type,
            SUM(pti.line_total) as total_amount,
            SUM(CASE 
                WHEN COALESCE(pti.tax_type, 'VAT') = 'VAT' THEN pti.line_total - (pti.line_total / 1.12)
                ELSE 0 
            END) as vat_amount,
            SUM(pti.vat_exemption) as vat_exemption
        FROM pos_transaction_items pti
        JOIN pos_transactions pt ON pti.pos_transaction_id = pt.id
        JOIN sales_transactions st ON pt.sale_id = st.id
        WHERE st.status NOT IN ('Void', 'Voided', 'Cancelled', 'Returned')
        AND pt.is_training = 0
        ${terminalCondition}
        ${ptDateCondition}
        GROUP BY pti.tax_type
    `;
    const vatAdjustmentResults = await query(vatAdjustmentSql, allParams) as any[];

    // ── 7. Returns & Voids ────────────────────────────────────────────────────
    let returnsDateCondition = ' AND st.updated_at >= ? AND st.updated_at <= ?';
    let returnsParams = [startDate, endDate];

    if (shiftId) {
        returnsDateCondition = ' AND pt.shift_id = ?';
        returnsParams = [shiftId];
    }

    // The refund comes from the RETURN's own row, not from the original sale.
    // app/api/sales/returns inserts a new pos_transactions row typed 'return'
    // carrying total_amount = -refundedAmount, reusing the original sale's
    // sale_id; it writes no sales_transactions row of its own and leaves the
    // original sale's st.total untouched.
    //
    // This mirrors the fix already made in app/api/sales/z-reading/route.ts
    // (see its returnsSql), which this report had never picked up. The previous
    // `SUM(st.total) ... WHERE st.status = 'Returned'` was wrong three ways:
    //
    //   1. st.total is the WHOLE original sale, not the amount refunded.
    //   2. A partial return leaves status = 'Paid', so `status = 'Returned'`
    //      matched nothing and reported 0.00. Live data carries only 'Paid' and
    //      'Voided' statuses, so this query returned 0 for every range.
    //   3. Joining back to sales_transactions pulled the original sale's full
    //      total into the sales bucket a second time.
    //
    // ABS() because total_amount is stored negative (money out). Dating is on
    // pt.created_at — the REFUND's date — so a refund given the day after the
    // sale lands in the period it actually happened in.
    const returnsSql = `
        SELECT ABS(COALESCE(SUM(pt.total_amount), 0)) as total_returns,
               COUNT(*) as return_count
        FROM pos_transactions pt
        WHERE pt.transaction_type = 'return'
        AND pt.is_training = 0
        ${returnOnLiveSaleSql('pt')}
        ${terminalCondition}
        ${returnsDateCondition.replace(/st\.updated_at/g, 'pt.created_at')}
    `;
    const [returnsResult] = await query(returnsSql, [...terminalParams, ...returnsParams]) as any[];
    // Merchandise Credit slips (not exchange legs): held out of the drawer below.
    const [slipResult] = await query(
        returnsSql.replace("WHERE pt.transaction_type = 'return'", `WHERE ${merchandiseCreditSlipSql('pt')} AND pt.transaction_type = 'return'`),
        [...terminalParams, ...returnsParams]
    ) as any[];
    const merchandiseCreditSlip = safeParseFloat(slipResult?.total_returns);

    const voidSql = `
        SELECT SUM(st.total) as total_void, COUNT(*) as void_count
        FROM sales_transactions st
        JOIN pos_transactions pt ON st.id = pt.sale_id AND pt.transaction_type = 'sale'
        WHERE st.status IN ('Void', 'Voided', 'Cancelled')
        AND pt.is_training = 0
        ${terminalCondition}
        ${returnsDateCondition}
    `;
    const [voidResult] = await query(voidSql, [...terminalParams, ...returnsParams]) as any[];

    // ── 8. Starting cash (Latest Shift Only) ───────────────────────────
    let shiftSql = `
        SELECT 
            s.starting_cash as total_starting_cash,
            s.actual_cash as total_actual_cash,
            s.cash_difference as total_cash_difference
        FROM shifts s
        WHERE s.start_time >= ? AND s.start_time <= ?
    `;
    const shiftParams: any[] = [startDate, endDate];
    if (!isAllTerminals) {
        shiftSql += ' AND s.terminal_id = ? ORDER BY s.start_time DESC LIMIT 1';
        shiftParams.push(terminalId);
    } else {
        // If all terminals, just sum the latest shifts per terminal
        shiftSql = `
            SELECT 
                SUM(starting_cash) as total_starting_cash,
                SUM(actual_cash) as total_actual_cash,
                SUM(cash_difference) as total_cash_difference
            FROM shifts
            WHERE start_time >= ? AND start_time <= ?
        `;
    }
    const shiftResultArray = await query(shiftSql, shiftParams) as any[];
    const shiftResult = shiftResultArray[0] || {};

    // Sums for overall totals based on the shift query
    const startingCash = safeParseFloat(shiftResult.total_starting_cash);
    const actualCash   = safeParseFloat(shiftResult.total_actual_cash);
    const cashVariance = safeParseFloat(shiftResult.total_cash_difference);

    // ── 9. Business settings & terminal info ─────────────────────────────────
    const [settingsResult] = await query(`SELECT * FROM pos_settings LIMIT 1`) as any[];

    let headerTerminalInfo = { min: '', sn: '', name: '', permitNo: '', accreditationNo: '' };
    if (!isAllTerminals) {
        const [termResult] = await query(
            `SELECT min_number, serial_number, permit_no, accreditation_no, name FROM pos_terminals WHERE id = ?`,
            [terminalId]
        ) as any[];
        headerTerminalInfo = {
            min: termResult?.min_number || '',
            sn: termResult?.serial_number || '',
            permitNo: termResult?.permit_no || '',
            accreditationNo: termResult?.accreditation_no || '',
            name: termResult?.name || ''
        };
    }

    // ── Computations ──────────────────────────────────────────────────────────
    const completedDiscounts = safeParseFloat(overallTotals?.completed_discounts);
    const totalReturns      = safeParseFloat(returnsResult?.total_returns);
    const totalVoid         = safeParseFloat(voidResult?.total_void);

    // VAT removed from SC/PWD/Solo Parent lines: the reading's VAT adjustment.
    const vatExemption = vatAdjustmentResults.reduce((s: number, v: any) => s + safeParseFloat(v.vat_exemption), 0);

    // Gross = everything rung up; Net = gross less discounts, voids and
    // RETURNS. Same rule as the Z-reading (lib/reading-totals.ts). This used to
    // add returns to gross and leave net = sales, so net ignored refunds.
    const { gross: grossSales, net: netSales } = readingTotals({
        sales: safeParseFloat(overallTotals?.net_sales),
        discounts: completedDiscounts,
        voids: totalVoid,
        returns: totalReturns,
        vatExemption,
    });

    // VAT Breakdown - Use actual sums from items for accuracy
    const vatRow = vatAdjustmentResults.find((v: any) => v.tax_type === 'VAT');
    const vatTotalAmount = safeParseFloat(vatRow?.total_amount);
    const vatAmount      = safeParseFloat(vatRow?.vat_amount);
    const vatSales       = vatTotalAmount - vatAmount;

    const vatExemptSales = safeParseFloat(
        vatAdjustmentResults.find((v: any) => v.tax_type === 'VAT_EXEMPT')?.total_amount
    );
    const zeroRatedSales = safeParseFloat(
        vatAdjustmentResults.find((v: any) => v.tax_type === 'ZERO_RATED')?.total_amount
    );
    const nonVatSales = safeParseFloat(
        vatAdjustmentResults.find((v: any) => v.tax_type === 'NON_VAT')?.total_amount
    );

    const cashSalesObj = paymentResults.find((p: any) => p.payment_method?.toUpperCase() === 'CASH');
    const cashSales    = safeParseFloat(cashSalesObj?.amount);
    // A Merchandise Credit slip is spent later, so its value is held out of the
    // expected cash (the End Shift dialog does the same).
    const cashInDrawer = startingCash + cashSales - slipHeldOutOfDrawer(merchandiseCreditSlip, cashSales);

    const data = {
        terminalId: isAllTerminals ? 'ALL TERMINALS' : terminalId,
        terminalName: isAllTerminals ? 'All Terminals' : (headerTerminalInfo.name || terminalId),
        startDate,
        endDate,
        grossSales,
        netSales,
        totalDiscounts: completedDiscounts,
        transactionCount: safeInt(overallTotals?.transaction_count),
        vatSales,
        vatAmount,
        vatExempt: vatExemptSales,
        zeroRated: zeroRatedSales,
        nonVat: nonVatSales,
        voidAmount: totalVoid,
        voidCount: safeInt(voidResult?.void_count),
        returnAmount: totalReturns,
        returnCount: safeInt(returnsResult?.return_count),
        vatAdjustment: vatExemption,
        startingCash,
        cashSales,
        cashInDrawer,
        actualCash,
        variance: cashVariance,
        paymentMethods: paymentResults.map((p: any) => ({
            name: p.payment_method || 'Unknown',
            amount: safeParseFloat(p.amount)
        })),
        discountSummary: [
            ...discountSummaryResults.map((d: any) => ({
                type: d.discount_type,
                amount: safeParseFloat(d.total_amount),
                count: safeInt(d.txn_count),
                itemCount: safeInt(d.item_count)
            })),
            // Add transaction-level discounts if they exist
            ...(completedDiscounts > discountSummaryResults.reduce((s: number, d: any) => s + safeParseFloat(d.total_amount), 0) + 0.01
                ? [{
                    type: 'transaction',
                    amount: completedDiscounts - discountSummaryResults.reduce((s: number, d: any) => s + safeParseFloat(d.total_amount), 0),
                    count: safeInt(overallTotals?.transaction_count), // Approximate
                    itemCount: 0
                }]
                : [])
        ],
        salesAdjustment: {
            void:   { count: safeInt(voidResult?.void_count),    amount: totalVoid },
            return: { count: safeInt(returnsResult?.return_count), amount: totalReturns }
        },
        terminals: terminalResults.map((t: any) => ({
            terminalId:       t.terminal_id,
            terminalName:     t.terminal_name || t.terminal_id,
            netSales:         safeParseFloat(t.net_sales),
            transactionCount: safeInt(t.transaction_count)
        })),
        cashiers: cashiers.map((c: any) => ({
            cashierName:      c.cashier_name || 'Unknown',
            cashierId:        c.cashier_id,
            netSales:         safeParseFloat(c.net_sales),
            transactionCount: safeInt(c.transaction_count)
        })),
        businessSettings: {
            businessName:  settingsResult?.business_name || 'Business Name',
            address:       settingsResult?.address || '',
            tin:           settingsResult?.tin || '',
            contactNumber: settingsResult?.contact_number || '',
            vatRegistration: settingsResult?.vat_registration || 'VAT',
            ...supplierFromRow(settingsResult)
        },
        terminalInfo: headerTerminalInfo
    };

    return NextResponse.json({ 
      success: true, 
      data,
      debug: {
        startDate,
        endDate,
        terminalId: terminalId || 'all'
      }
    });

  } catch (error: any) {
    console.error('Error fetching overall reading:', error);
    return NextResponse.json({ success: false, error: 'Failed to fetch overall reading', details: error.message }, { status: 500 });
  }
}
