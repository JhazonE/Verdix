'use client';

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { getApiUrl } from '@/lib/api-config';
import { TopSellingProductsChart } from './top-selling-products-chart';
import { SalesByCategoryChart } from './sales-by-category-chart';
import { DateRangeFilter, useDateRange } from './date-range-filter';

type Data = { topProducts: { name: string; sales: number }[]; salesByCategory: { name: string; value: number }[] };

/**
 * Top Selling Products and Sales by Category under ONE date filter, so the two
 * lists always describe the same period.
 */
export function TopSellersSection({ refreshKey = 0 }: { refreshKey?: number }) {
  const filter = useDateRange('this_month', refreshKey);
  const { range, invalid, label } = filter;
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (invalid) return;
    let cancelled = false;
    setLoading(true);
    const qs = new URLSearchParams();
    if (range.from) qs.set('from', range.from);
    if (range.to) qs.set('to', range.to);
    (async () => {
      try {
        const res = await fetch(getApiUrl(`/reports/top-sellers?${qs.toString()}`));
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body?.error || `Request failed (${res.status})`);
        if (!cancelled) {
          setData(body);
          setError(null);
        }
      } catch (err: any) {
        if (!cancelled) setError(err?.message || 'Failed to load');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [range.from, range.to, invalid, refreshKey]);

  // Keep the previous lists on screen, dimmed, while a new range loads — no
  // layout jump and no spinner flash on every filter change.
  const dimmed = loading && !!data;

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Best Sellers</h2>
          <p className="text-sm text-muted-foreground">
            Revenue by product and category · <span className="font-medium text-foreground">{label}</span>
          </p>
        </div>
        <div className="flex items-center gap-2">
          {dimmed && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
          <DateRangeFilter
            state={filter}
            presets={['today', 'yesterday', 'this_week', 'this_month', 'last_month', 'last_30', 'this_year', 'all']}
          />
        </div>
      </div>

      {invalid ? (
        <p className="text-sm text-destructive">The “From” date is after the “To” date.</p>
      ) : error ? (
        <p className="text-sm text-destructive">Failed to load best sellers: {error}</p>
      ) : null}

      <div className={`grid gap-4 lg:grid-cols-2 transition-opacity ${dimmed ? 'opacity-50' : ''}`}>
        {!data && loading ? (
          <div className="lg:col-span-2 flex h-[300px] items-center justify-center">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
          </div>
        ) : (
          <>
            <TopSellingProductsChart data={data?.topProducts} periodLabel={label} />
            <SalesByCategoryChart data={data?.salesByCategory} periodLabel={label} />
          </>
        )}
      </div>
    </section>
  );
}
