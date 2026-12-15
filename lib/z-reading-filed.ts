import { format } from 'date-fns';
import { query } from './mysql';

// Filed Z-readings as the printer takes them: used by the history reprint and
// the e-journal, so both show what was filed.

export const safeParseFloat = (val: any): number => {
    if (val === null || val === undefined) return 0;
    const n = parseFloat(val);
    return isNaN(n) ? 0 : n;
}

export const safeInt = (val: any): number => {
    if (val === null || val === undefined) return 0;
    if (typeof val === 'bigint') return Number(val);
    return parseInt(val);
}

// The Z-reading INSERT writes `vatable_sales`; `vat_sales` is a legacy column
// left at its default (see lib/integrations/sta-lucia/send-z-reading.ts).
// Reading the legacy one reprinted every filed reading with VATABLE SALES 0.00.
export const filedVatableSales = (row: { vatable_sales?: unknown; vat_sales?: unknown }): number =>
    row.vatable_sales === null || row.vatable_sales === undefined
        ? safeParseFloat(row.vat_sales)
        : safeParseFloat(row.vatable_sales);

// Where a reading's period began when no earlier reading marks it: the first
// transaction it covers. Null when there was none — the report then says so
// rather than inventing an opening hour.
export async function firstTransactionAt(terminalId: string | null | undefined, until: string | Date): Promise<Date | null> {
    const scoped = Boolean(terminalId) && terminalId !== 'all';
    const [row] = await query(
        `SELECT MIN(created_at) AS first_at FROM pos_transactions
         WHERE is_training = 0 AND created_at <= ?${scoped ? ' AND terminal_id = ?' : ''}`,
        scoped ? [until, terminalId] : [until],
    ) as any[];
    return row?.first_at ?? null;
}

/**
 * @param conditions extra SQL on `z.`, each starting with AND
 * @param business   the heading the report carries
 */
export async function loadFiledZReadings(
    conditions: string,
    params: any[],
    business: { name: string; address: string },
): Promise<any[]> {
    const businessName = business.name;
    const businessAddress = business.address;
    let querySql = `
        SELECT z.*, pt.name AS terminal_name, pt.min_number AS terminal_min, pt.serial_number AS terminal_sn,
               pt.permit_no AS terminal_permit_no, pt.accreditation_no AS terminal_accreditation_no,
               pt.permit_date_issued AS terminal_permit_date_issued,
               (SELECT MAX(p.report_date) FROM z_readings p
                 WHERE p.terminal_id = z.terminal_id AND p.report_date < z.report_date) AS previous_report_date
        FROM z_readings z
        LEFT JOIN pos_terminals pt ON pt.id = z.terminal_id COLLATE utf8mb4_unicode_ci
        WHERE 1=1
    `;
    querySql += conditions + ' ORDER BY z.report_date DESC';

    const results = await query(querySql, params) as any[];

    // Only a terminal's very first reading has no earlier one to start from.
    for (const row of results) {
        row.interval_start = row.previous_report_date
            ?? await firstTransactionAt(row.terminal_id, row.report_date);
    }

    const mappedResults = results.map((row: any) => {
         let paymentMethods = [];
         try {
            const parsed = typeof row.payment_methods === 'string' ? JSON.parse(row.payment_methods) : row.payment_methods;
            paymentMethods = Array.isArray(parsed) ? parsed : [];
         } catch (e) {
            paymentMethods = [];
         }

         let discountSummary = [];
         try {
             const parsed = typeof row.discount_summary === 'string' ? JSON.parse(row.discount_summary) : row.discount_summary;
             discountSummary = Array.isArray(parsed) ? parsed : [];
         } catch (e) {}

         let salesAdjustment = { void: { count: 0, amount: 0 }, return: { count: 0, amount: 0 } };
         try {
             const parsed = typeof row.sales_adjustment === 'string' ? JSON.parse(row.sales_adjustment) : row.sales_adjustment;
             if (parsed) salesAdjustment = parsed;
         } catch (e) {}

         let cashierBreakdown: any[] = [];
         try {
             const parsed = typeof row.cashier_breakdown === 'string' ? JSON.parse(row.cashier_breakdown) : row.cashier_breakdown;
             cashierBreakdown = Array.isArray(parsed) ? parsed : [];
         } catch (e) {}

         return {
            id: row.reading_number,
            date: format(new Date(row.report_date), 'yyyy-MM-dd HH:mm:ss'),
            reportDate: new Date(row.report_date),
            intervalStartDate: row.interval_start,
            businessName, 
            address: businessAddress,
            grossSales: safeParseFloat(row.gross_sales),
            returns: safeParseFloat(row.returns),
            discounts: safeParseFloat(row.discounts),
            netSales: safeParseFloat(row.net_sales),
            vatSales: filedVatableSales(row),
            vatAmount: safeParseFloat(row.vat_amount),
            vatExempt: safeParseFloat(row.vat_exempt),
            zeroRated: safeParseFloat(row.zero_rated),
            nonVat: safeParseFloat(row.non_vat),
            paymentMethods: paymentMethods.map((pm: any) => ({
                name: String(pm.name),
                amount: safeParseFloat(pm.amount)
            })),
            transactionCount: safeInt(row.transaction_count),
            startingCash: safeParseFloat(row.starting_cash),
            cashSales: safeParseFloat(row.cash_sales),
            cashInDrawer: safeParseFloat(row.cash_in_drawer),
            // The PERSISTED figures from the filed row, never a fresh
            // recomputation: re-printing a filed Z-reading must show what
            // it reported when filed, even if a transfer row was later
            // corrected. Rows filed before these columns existed read 0.00.
            cashDeposit: safeParseFloat(row.cash_deposit),
            cashPickup: safeParseFloat(row.cash_pickup),
            cashierName: row.cashier_name,
            terminalId: row.terminal_id,
            terminalName: row.terminal_name || undefined,
            terminalMin: row.terminal_min || '',
            terminalSerialNumber: row.terminal_sn || '',
            terminalPermitNo: row.terminal_permit_no || '',
            terminalAccreditationNo: row.terminal_accreditation_no || '',
            terminalPermitDateIssued: row.terminal_permit_date_issued || '',
            minSaleId: row.min_sale_id || '',
            maxSaleId: row.max_sale_id || '',
            minSaleOrId: row.min_sale_or_id || '',
            maxSaleOrId: row.max_sale_or_id || '',
            minVoidId: row.min_void_id || '',
            maxVoidId: row.max_void_id || '',
            minVoidOrId: row.min_void_or_id || '',
            maxVoidOrId: row.max_void_or_id || '',
            minReturnId: row.min_return_id || '',
            maxReturnId: row.max_return_id || '',
            minReturnOrId: row.min_return_or_id || '',
            maxReturnOrId: row.max_return_or_id || '',
            previousReading: safeParseFloat(row.previous_reading), 
            runningTotal: safeParseFloat(row.running_total),
            voidAmount: safeParseFloat(row.void_amount),
            vatAdjustment: safeParseFloat(row.vat_adjustment),
            vatOnReturns: safeParseFloat(row.vat_on_returns),
            discountSummary,
            salesAdjustment,
            actualCash: safeParseFloat(row.actual_cash),
            variance: safeParseFloat(row.cash_difference),
            zCounter: safeInt(row.z_counter),
            resetCounter: safeInt(row.reset_counter),
            cashierBreakdown
         };

    });
return mappedResults;
}
