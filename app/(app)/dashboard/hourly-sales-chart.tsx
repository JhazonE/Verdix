'use client';

import { useEffect, useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ChartConfig, ChartContainer, ChartTooltip } from '@/components/ui/chart';
import { Loader2 } from 'lucide-react';
import { getApiUrl } from '@/lib/api-config';
import {
  DashboardTooltip,
  HeaderStat,
  formatCount,
  formatHour,
  formatPeso,
  formatPesoCompact,
} from './chart-utils';
import { DateRangeFilter, useDateRange } from './date-range-filter';

const chartConfig = {
  sales: { label: 'Sales', color: 'hsl(var(--primary))' },
} satisfies ChartConfig;

type HourlyRow = { hour: string; sales: number; count: number };
type Point = { hour: number; label: string; sales: number; count: number };

// Hours always shown even on a quiet day, so the axis reads as a store day
// rather than collapsing to the one hour that had a sale.
const DEFAULT_OPEN = 8;
const DEFAULT_CLOSE = 20;

const daysBetween = (from: string, to: string) => {
  const [a, b] = [from, to].map((s) => {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d).getTime();
  });
  return Math.round((b - a) / 86_400_000) + 1;
};

export function HourlySalesChart({ refreshKey = 0 }: { refreshKey?: number }) {
  const filter = useDateRange('today', refreshKey);
  const { range, invalid } = filter;
  const [data, setData] = useState<HourlyRow[] | null>(null);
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
        const res = await fetch(getApiUrl(`/sales/hourly?${qs.toString()}`));
        const result = await res.json().catch(() => ({}));
        if (!res.ok || !result.success) throw new Error(result.error || 'Failed to fetch hourly sales');
        if (!cancelled) {
          setData(result.data);
          setError(null);
        }
      } catch (err: any) {
        if (!cancelled) setError(err.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [range.from, range.to, invalid, refreshKey]);

  // Every preset offered here has both ends, so a range is always bounded.
  const days = range.from && range.to ? daysBetween(range.from, range.to) : 1;
  const multiDay = days > 1;

  const { points, total, transactions, peak } = useMemo(() => {
    const all: Point[] = (data || []).map((r) => {
      const hour = parseInt(r.hour, 10);
      return { hour, label: formatHour(hour), sales: Number(r.sales) || 0, count: Number(r.count) || 0 };
    });
    const active = all.filter((p) => p.sales !== 0 || p.count > 0);
    const first = active.length ? Math.min(active[0].hour, DEFAULT_OPEN) : DEFAULT_OPEN;
    const last = active.length ? Math.max(active[active.length - 1].hour, DEFAULT_CLOSE) : DEFAULT_CLOSE;
    const points = all.filter((p) => p.hour >= first && p.hour <= last);
    const peak = active.reduce<Point | null>((best, p) => (!best || p.sales > best.sales ? p : best), null);
    return {
      points,
      total: all.reduce((s, p) => s + p.sales, 0),
      transactions: all.reduce((s, p) => s + p.count, 0),
      peak,
    };
  }, [data]);

  const isToday = filter.preset === 'today';
  const dimmed = loading && !!data;

  return (
    <Card className="glass-card border-none shadow-sm h-full">
      <CardHeader className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1.5">
            <CardTitle>Hourly Sales</CardTitle>
            <CardDescription>By hour · {filter.label}</CardDescription>
          </div>
          <div className="flex items-center gap-2">
            {dimmed && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
            <DateRangeFilter
              state={filter}
              presets={['today', 'yesterday', 'this_week', 'last_7', 'this_month', 'last_month', 'last_30', 'last_90', 'this_year']}
            />
          </div>
        </div>
        {data && !invalid && (
          <div className="flex flex-wrap gap-x-8 gap-y-2">
            <HeaderStat
              label={isToday ? 'Today' : 'Total'}
              value={formatPeso(total)}
              hint={multiDay ? `Each hour added up over ${days} days` : undefined}
            />
            <HeaderStat label="Transactions" value={formatCount(transactions)} />
            <HeaderStat
              label={multiDay ? 'Busiest hour' : 'Peak hour'}
              value={peak && peak.sales > 0 ? peak.label : '—'}
              hint={
                peak && peak.sales > 0
                  ? multiDay
                    ? `${formatPeso(peak.sales)} · avg ${formatPeso(peak.sales / days)}/day`
                    : formatPeso(peak.sales)
                  : undefined
              }
            />
          </div>
        )}
      </CardHeader>
      <CardContent>
        {invalid ? (
          <div className="h-[300px] flex items-center justify-center text-sm text-destructive">
            The “From” date is after the “To” date.
          </div>
        ) : error && !data ? (
          <div className="h-[300px] flex items-center justify-center text-sm text-destructive">{error}</div>
        ) : !data ? (
          <div className="h-[300px] flex items-center justify-center">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
          </div>
        ) : total === 0 && transactions === 0 ? (
          <div className={`h-[300px] flex flex-col items-center justify-center gap-1 text-center transition-opacity ${dimmed ? 'opacity-50' : ''}`}>
            <p className="text-sm font-medium">{isToday ? 'No sales yet today' : 'No sales in this period'}</p>
            {isToday && <p className="text-xs text-muted-foreground">Each hour's sales will appear here as they come in.</p>}
          </div>
        ) : (
          <div className={`transition-opacity ${dimmed ? 'opacity-50' : ''}`}>
            {error && <p className="mb-2 text-xs text-destructive">Refresh failed: {error}</p>}
            <ChartContainer config={chartConfig} className="h-[300px] w-full">
              <BarChart accessibilityLayer data={points} margin={{ left: 0, right: 8, top: 8 }}>
                <CartesianGrid vertical={false} />
                <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} interval="preserveStartEnd" minTickGap={8} />
                <YAxis tickLine={false} axisLine={false} width={56} tickFormatter={formatPesoCompact} allowDecimals={false} />
                <ChartTooltip
                  cursor={{ fill: 'hsl(var(--muted))', opacity: 0.5 }}
                  content={({ active, payload }) => {
                    if (!active || !payload?.length) return null;
                    const p = payload[0].payload as Point;
                    const rows = [
                      { label: 'Sales', value: formatPeso(p.sales), color: 'hsl(var(--primary))' },
                      { label: 'Transactions', value: formatCount(p.count) },
                    ];
                    if (multiDay) rows.push({ label: 'Average per day', value: formatPeso(p.sales / days) });
                    return <DashboardTooltip title={`${p.label} – ${formatHour(p.hour + 1)}`} rows={rows} />;
                  }}
                />
                <Bar dataKey="sales" fill="var(--color-sales)" radius={[4, 4, 0, 0]} maxBarSize={36} />
              </BarChart>
            </ChartContainer>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
