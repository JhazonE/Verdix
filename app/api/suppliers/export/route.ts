import { NextRequest, NextResponse } from 'next/server';
import { query } from '../../../../lib/mysql';

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const search = searchParams.get('search');
    const paymentTerms = searchParams.get('paymentTerms');
    const orderSchedule = searchParams.get('orderSchedule');
    const company = searchParams.get('company');
    const hasBalance = searchParams.get('hasBalance') === 'true';

    // Each total is summed on its own: joining the tables directly counted every
    // PO once per payment and every payment once per PO. The balance must match
    // getSuppliersWithBalance (Balance to Supplier page).
    let sql = `
      SELECT
        s.*,
        COALESCE(po.total, 0) as total_purchases,
        COALESCE(sp.total, 0) as total_payments,
        COALESCE(cm.total, 0) as total_credit_memos,
        COALESCE(po.total, 0) - COALESCE(sp.total, 0) - COALESCE(cm.total, 0) as balance
      FROM suppliers s
      LEFT JOIN (
        SELECT supplier_id, SUM(total) as total FROM purchase_orders
        WHERE status != 'Cancelled' GROUP BY supplier_id
      ) po ON s.id = po.supplier_id
      LEFT JOIN (
        SELECT supplier_id, SUM(amount) as total FROM supplier_payments GROUP BY supplier_id
      ) sp ON s.id = sp.supplier_id
      LEFT JOIN (
        SELECT supplier_id, SUM(amount) as total FROM supplier_credit_memos GROUP BY supplier_id
      ) cm ON s.id = cm.supplier_id
      WHERE 1=1
    `;
    const params: any[] = [];

    if (search) {
      sql += ' AND (s.name LIKE ? OR s.company LIKE ?)';
      params.push(`%${search}%`, `%${search}%`);
    }

    if (paymentTerms && paymentTerms !== 'all') {
      sql += ' AND s.payment_terms = ?';
      params.push(paymentTerms);
    }

    if (orderSchedule) {
      sql += ' AND s.order_schedule LIKE ?';
      params.push(`%${orderSchedule}%`);
    }

    if (company) {
      sql += ' AND s.company LIKE ?';
      params.push(`%${company}%`);
    }

    if (hasBalance) {
      sql += ' HAVING balance > 0';
    }

    sql += ' ORDER BY s.name ASC';

    const suppliers = await query(sql, params);

    return NextResponse.json({
      success: true,
      data: suppliers.map((s: any) => ({
        ...s,
        contactNumber: s.contact_number,
        mobilePhone: s.mobile_phone,
        paymentTerms: s.payment_terms,
        orderSchedule: s.order_schedule,
        markupPercentage: s.markup_percentage ? parseFloat(s.markup_percentage) : 0,
        totalPurchases: parseFloat(s.total_purchases || 0),
        totalPayments: parseFloat(s.total_payments || 0),
        totalCreditMemos: parseFloat(s.total_credit_memos || 0),
        balance: parseFloat(s.balance || 0)
      })),
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error('Error exporting suppliers:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to fetch suppliers for export' },
      { status: 500 }
    );
  }
}
