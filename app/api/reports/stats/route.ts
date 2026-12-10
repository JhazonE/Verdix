import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/mysql';
import { getFiscalYearRange, getCurrentFiscalYear, toLocalYmd } from '@/lib/fiscal-utils';
import { backofficeInvoiceSql } from '@/lib/backoffice-sales';
import { posSaleSql } from '@/lib/pos-sales';
import { getSalesSummary } from '@/lib/dashboard-sales-summary';

/**
 * Dashboard figures that are not tied to the dashboard's date filters: the
 * fiscal-year revenue card and the two stock snapshot cards.
 *
 * Everything date-filtered has its own endpoint: the KPI cards
 * (/api/reports/sales-summary), Sales Over Time (/sales-over-time), Hourly
 * Sales (/api/sales/hourly) and Best Sellers (/top-sellers).
 */
export async function GET(request: NextRequest) {
    try {
        const { searchParams } = new URL(request.url);

        const settingsResult = await query('SELECT fiscal_year_start_month FROM pos_settings LIMIT 1') as any[];
        const startMonth = settingsResult[0]?.fiscal_year_start_month || 1;
        const currentFiscalYear = getCurrentFiscalYear(startMonth);

        // Optional ?fiscalYear= override; fall back to current fiscal year.
        const requestedFy = parseInt(searchParams.get('fiscalYear') || '', 10);
        const fiscalYear = Number.isFinite(requestedFy) ? requestedFy : currentFiscalYear;
        const { startDate, endDate } = getFiscalYearRange(fiscalYear, startMonth);

        // Fiscal-year revenue uses the same definition as the KPI cards (POS
        // net of returns on the day returned, plus back-office invoices), so a
        // fiscal year that is a calendar year equals "This year" there.
        const fiscal = await getSalesSummary({ from: toLocalYmd(startDate), to: toLocalYmd(endDate) });

        // Available fiscal years: from the earliest sale through the current FY.
        // Back-office invoices count as sales (lib/backoffice-sales.ts); POS
        // sales are every non-void, non-training sale (lib/pos-sales.ts).
        const [firstSaleRow] = await query(
            `SELECT MIN(d) AS first_date FROM (
                SELECT MIN(st.invoice_date) AS d FROM sales_transactions st WHERE ${posSaleSql('st')}
                UNION ALL
                SELECT MIN(sinv.invoice_date) FROM sales_invoices sinv WHERE ${backofficeInvoiceSql('sinv')}
            ) firsts`
        ) as any[];
        const availableFiscalYears: number[] = [];
        if (firstSaleRow?.first_date) {
            const firstFy = getCurrentFiscalYear(startMonth, new Date(firstSaleRow.first_date));
            for (let y = firstFy; y <= currentFiscalYear; y++) availableFiscalYears.push(y);
        } else {
            availableFiscalYears.push(currentFiscalYear);
        }

        // Stock snapshots. Services and packages are excluded: a service has no
        // stock and would sit permanently in Low Stock.
        const [stock] = await query(
            `SELECT
                (SELECT COUNT(*) FROM products
                  WHERE type = 'standard' AND stock > 0
                    AND (stock < reorder_point OR stock < (SELECT COALESCE(low_stock_threshold, 0) FROM pos_settings LIMIT 1))
                ) AS low_stock_items,
                (SELECT COUNT(*) FROM products WHERE type = 'standard') AS total_items`
        ) as any[];

        return NextResponse.json({
            summary: {
                totalRevenueFiscalYTD: fiscal.revenue,
                fiscalYear,
                fiscalStartMonth: startMonth,
                availableFiscalYears,
                lowStockItems: parseInt(stock.low_stock_items, 10),
                totalItems: parseInt(stock.total_items, 10),
            },
        });

    } catch (error: any) {
        console.error('Error fetching reports stats:', error);

        const isDev = process.env.NODE_ENV !== 'production';
        // mysql2 surfaces connection failures via error.code — treat these as
        // "database unavailable" (503) so the client can tell a down DB apart
        // from an actual server bug (500).
        const connectionErrorCodes = [
            'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH',
            'PROTOCOL_CONNECTION_LOST', 'ER_CON_COUNT_ERROR', 'ER_ACCESS_DENIED_ERROR',
        ];
        const isDbUnavailable = typeof error?.code === 'string' && connectionErrorCodes.includes(error.code);

        if (isDbUnavailable) {
            return NextResponse.json(
                {
                    error: 'Database unavailable. Please ensure the database service is running.',
                    code: 'DB_UNAVAILABLE',
                    ...(isDev && { detail: error.message }),
                },
                { status: 503 }
            );
        }

        return NextResponse.json(
            {
                error: 'Failed to fetch reports statistics',
                ...(isDev && { detail: error?.message }),
            },
            { status: 500 }
        );
    }
}
