import { NextRequest, NextResponse } from 'next/server';
import { getTopSellers, isYmd } from '@/lib/dashboard-top-sellers';

export const dynamic = 'force-dynamic';

/**
 * Dashboard Top Selling Products + Sales by Category for a date range.
 *   ?from=YYYY-MM-DD&to=YYYY-MM-DD  — both inclusive, both optional
 *   (neither = all time, the same figures /api/reports/stats returns).
 */
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const from = searchParams.get('from');
  const to = searchParams.get('to');

  if ((from && !isYmd(from)) || (to && !isYmd(to))) {
    return NextResponse.json({ error: 'from/to must be YYYY-MM-DD' }, { status: 400 });
  }
  if (from && to && from > to) {
    return NextResponse.json({ error: 'from must not be after to' }, { status: 400 });
  }

  try {
    const result = await getTopSellers({ from: from || undefined, to: to || undefined });
    return NextResponse.json(result);
  } catch (error: any) {
    console.error('Error fetching top sellers:', error);
    return NextResponse.json({ error: 'Failed to fetch top sellers' }, { status: 500 });
  }
}
