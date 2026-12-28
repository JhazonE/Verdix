/**
 * Helpers for rows of /api/sales/by-date, whose `date` is a bucket label:
 * 'YYYY-MM-DD' (daily), the 1st of the month (monthly), or
 * 'YYYY-MM-DDTHH:00:00' (hourly). Client-safe, no database imports.
 */

/**
 * The transactions a Sales by Date row is made of, as /api/sales/transactions
 * filters. A month is clipped to the report's own range, since the row only
 * totals the days inside it.
 */
export function bucketRange(
  bucket: string,
  interval: string,
  from?: string,
  to?: string
): { startDate: string; endDate: string; hour?: number } {
  const day = bucket.slice(0, 10);
  if (interval === 'monthly') {
    const [y, m] = day.split('-').map(Number);
    const first = `${day.slice(0, 7)}-01`;
    const last = `${day.slice(0, 7)}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
    return {
      startDate: from && from > first ? from : first,
      endDate: to && to < last ? to : last,
    };
  }
  if (interval === 'hourly') return { startDate: day, endDate: day, hour: Number(bucket.slice(11, 13)) };
  return { startDate: day, endDate: day };
}

/** Hourly buckets over a range, summed into the 24 hours of the day. */
export function salesByHourOfDay(
  buckets: { date: string; totalRevenue: number; transactionCount: number }[]
): { hour: string; sales: number; count: number }[] {
  const hours = Array.from({ length: 24 }, (_, h) => ({
    hour: `${String(h).padStart(2, '0')}:00`,
    sales: 0,
    count: 0,
  }));
  for (const b of buckets) {
    const h = hours[Number(b.date.slice(11, 13))];
    if (!h) continue;
    h.sales += Number(b.totalRevenue) || 0;
    h.count += Number(b.transactionCount) || 0;
  }
  return hours;
}
