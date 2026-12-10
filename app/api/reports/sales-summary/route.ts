import { NextRequest, NextResponse } from 'next/server';
import { getSalesSummary, previousPeriod } from '@/lib/dashboard-sales-summary';
import { isYmd } from '@/lib/dashboard-top-sellers';

export const dynamic = 'force-dynamic';

/**
 * Dashboard KPI cards: revenue, transactions and items sold for a date range.
 *   ?from=YYYY-MM-DD&to=YYYY-MM-DD — both inclusive, both optional (none = all time)
 * When both ends are given, `previous` holds the same figures for the period of
 * equal length just before it, so the cards can show the change.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const from = searchParams.get('from') || undefined;
  const to = searchParams.get('to') || undefined;

  if ((from && !isYmd(from)) || (to && !isYmd(to))) {
    return NextResponse.json({ error: 'from/to must be YYYY-MM-DD' }, { status: 400 });
  }
  if (from && to && from > to) {
    return NextResponse.json({ error: 'from must not be after to' }, { status: 400 });
  }

  try {
    const prev = previousPeriod({ from, to });
    const [current, previous] = await Promise.all([
      getSalesSummary({ from, to }),
      prev ? getSalesSummary(prev) : Promise.resolve(null),
    ]);
    return NextResponse.json({ current, previous, previousRange: prev });
  } catch (error: any) {
    console.error('Error fetching sales summary:', error);
    return NextResponse.json({ error: 'Failed to fetch sales summary' }, { status: 500 });
  }
}
