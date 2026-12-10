import { NextRequest, NextResponse } from 'next/server';
import { getSalesOverTime } from '@/lib/dashboard-sales-over-time';
import { isYmd } from '@/lib/dashboard-top-sellers';

export const dynamic = 'force-dynamic';

/**
 * Dashboard Sales Over Time.
 *   ?from=YYYY-MM-DD&to=YYYY-MM-DD — both inclusive, both optional
 *   (no from = since the first sale, no to = today).
 * Daily points up to MAX_DAILY_POINTS days, monthly beyond.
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
    return NextResponse.json(await getSalesOverTime({ from: from || undefined, to: to || undefined }));
  } catch (error: any) {
    console.error('Error fetching sales over time:', error);
    return NextResponse.json({ error: 'Failed to fetch sales over time' }, { status: 500 });
  }
}
