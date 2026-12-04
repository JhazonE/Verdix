import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/mysql';
import { ensureBuyerColumns } from '@/lib/ensure-buyer-columns';
import { SALE_DOCUMENT_SELECT, hydrateSales } from '@/lib/pos/sale-documents';

export async function GET(request: NextRequest) {
  try {
    await ensureBuyerColumns();

    // 1. Fetch recent sales transactions
    const { searchParams } = new URL(request.url);
    const terminalId = searchParams.get('terminalId');
    const queryParam = searchParams.get('query');
    const customerId = searchParams.get('customerId');
    const dateFrom = searchParams.get('dateFrom');
    const dateTo = searchParams.get('dateTo');

    // 1. Fetch sales transactions
    // We join with pos_transactions to get terminal info and strictly filter POS sales
    let salesQuery = `${SALE_DOCUMENT_SELECT}
      WHERE LOWER(st.status) NOT IN ('voided', 'returned')
    `;

    const params: any[] = [];
    
    if (terminalId && terminalId !== 'all') {
        salesQuery += ' AND pt.terminal_id = ?';
        params.push(terminalId);
    }

    if (queryParam) {
        salesQuery += ' AND (pt.order_number LIKE ? OR st.id LIKE ? OR pt.si_number LIKE ? OR c.name LIKE ?)';
        params.push(`%${queryParam}%`, `%${queryParam}%`, `%${queryParam}%`, `%${queryParam}%`);
    }

    if (customerId) {
        salesQuery += ' AND st.customer_id = ?';
        params.push(customerId);
    }

    if (dateFrom) {
        salesQuery += ' AND DATE(st.created_at) >= ?';
        params.push(dateFrom);
    }

    if (dateTo) {
        salesQuery += ' AND DATE(st.created_at) <= ?';
        params.push(dateTo);
    }

    salesQuery += ' ORDER BY st.created_at DESC';

    const isFiltered = !!(queryParam || dateFrom || dateTo);
    salesQuery += isFiltered ? ' LIMIT 100' : ' LIMIT 50';

    const rawSales = await query(salesQuery, params);
    
    // Deduplicate sales by ID
    const uniqueSalesMap = new Map();
    rawSales.forEach((sale: any) => {
        if (!uniqueSalesMap.has(sale.id)) {
            uniqueSalesMap.set(sale.id, sale);
        }
    });

    // Cap results: more room when filtering, small "recent" view otherwise
    const sales = Array.from(uniqueSalesMap.values()).slice(0, isFiltered ? 50 : 20);

    const salesWithItems = await hydrateSales(sales);

    return NextResponse.json({
      success: true,
      data: salesWithItems,
    });
  } catch (error: any) {
    console.error('Error fetching recent sales:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to fetch recent sales' },
      { status: 500 }
    );
  }
}
