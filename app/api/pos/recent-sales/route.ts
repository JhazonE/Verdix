import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/mysql';
import { ensureBuyerColumns } from '@/lib/ensure-buyer-columns';
import { SALE_DOCUMENT_SELECT, hydrateSales } from '@/lib/pos/sale-documents';

const PAGE_SIZE = 20;

/**
 * POS sales, newest first, one page at a time. Pass the previous response's
 * `nextCursor` as `cursor` for the next page; it is null on the last one.
 *
 * The page's ids are picked first, off the created_at index, and only those
 * sales are read in full — so a page costs the same however long the history.
 */
export async function GET(request: NextRequest) {
  try {
    await ensureBuyerColumns();

    const { searchParams } = new URL(request.url);
    const terminalId = searchParams.get('terminalId');
    const search = searchParams.get('query');
    const customerId = searchParams.get('customerId');
    const dateFrom = searchParams.get('dateFrom');
    const dateTo = searchParams.get('dateTo');
    const cursor = searchParams.get('cursor');

    const where = ["st.status NOT IN ('Voided', 'Returned')"];
    const params: any[] = [];

    // Only sales rung up on a POS. EXISTS, not a join: a sale with returns has
    // several pos_transactions rows and must still count once towards the page.
    const posParams: any[] = [];
    let posRow = 'SELECT 1 FROM pos_transactions pt WHERE pt.sale_id = st.id';
    if (terminalId && terminalId !== 'all') {
      posRow += ' AND pt.terminal_id = ?';
      posParams.push(terminalId);
    }

    if (search) {
      const like = `%${search}%`;
      // Each table is searched once, up front, and the sales are then checked
      // against the matches; looking them up per sale took seconds on a long
      // history whenever the text matched few sales or none.
      where.push(`(st.id LIKE ?
        OR st.customer_id IN (
          SELECT /*+ SUBQUERY(MATERIALIZATION) */ c.id FROM customers c WHERE c.name LIKE ?)
        OR st.id IN (
          SELECT /*+ SUBQUERY(MATERIALIZATION) */ ps.sale_id FROM pos_transactions ps
           WHERE ps.order_number LIKE ? OR ps.si_number LIKE ?))`);
      params.push(like, like, like, like);
    }
    if (customerId) {
      where.push('st.customer_id = ?');
      params.push(customerId);
    }
    // Compared as ranges, not DATE(created_at), so the index applies.
    if (dateFrom) {
      where.push('st.created_at >= ?');
      params.push(dateFrom);
    }
    if (dateTo) {
      where.push('st.created_at < DATE_ADD(?, INTERVAL 1 DAY)');
      params.push(dateTo);
    }
    // The cursor is a sale id: MySQL looks its created_at up itself, so the
    // timestamp never makes a timezone-lossy round trip through the browser.
    if (cursor) {
      const cursorAt = '(SELECT cur.created_at FROM sales_transactions cur WHERE cur.id = ?)';
      where.push(`st.created_at <= ${cursorAt} AND (st.created_at < ${cursorAt} OR st.id < ?)`);
      params.push(cursor, cursor, cursor);
    }

    // Last, so it is only looked up for sales that pass everything else.
    where.push(`EXISTS (${posRow})`);
    params.push(...posParams);

    const pageRows = (await query(
      `SELECT /*+ NO_SEMIJOIN() */ st.id
         FROM sales_transactions st
        WHERE ${where.join(' AND ')}
        ORDER BY st.created_at DESC, st.id DESC
        LIMIT ${PAGE_SIZE + 1}`,
      params
    )) as any[];

    const ids = pageRows.slice(0, PAGE_SIZE).map((r) => r.id);
    const nextCursor = pageRows.length > PAGE_SIZE ? ids[ids.length - 1] : null;

    let data: any[] = [];
    if (ids.length) {
      // The sale's own POS row sorts before its returns, so it is the one kept.
      const rows = (await query(
        `${SALE_DOCUMENT_SELECT}
          WHERE st.id IN (?)
          ORDER BY pt.transaction_type = 'sale' DESC`,
        [ids]
      )) as any[];
      const byId = new Map<string, any>();
      for (const row of rows) if (!byId.has(row.id)) byId.set(row.id, row);
      data = await hydrateSales(ids.map((id) => byId.get(id)).filter(Boolean));
    }

    return NextResponse.json({ success: true, data, nextCursor });
  } catch (error: any) {
    console.error('Error fetching recent sales:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to fetch recent sales' },
      { status: 500 }
    );
  }
}
