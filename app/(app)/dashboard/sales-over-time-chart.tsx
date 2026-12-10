'use client';

import { useEffect, useMemo, useState } from 'react';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { Loader2 } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ChartContainer, ChartTooltip, type ChartConfig } from '@/components/ui/chart';
import { getApiUrl } from '@/lib/api-config';
import { DashboardTooltip, HeaderStat, formatPeso, formatPesoCompact } from './chart-utils';
import { DateRangeFilter, useDateRange } from './date-range-filter';

const chartConfig = {
  sales: { label: 'Sales', color: 'hsl(var(--primary))' },
} satisfies ChartConfig;

type Point = { key: string; label: string; fullLabel: string; sales: number };
type Data = { granularity: 'day' | 'month'; from: string; to: string; points: Point[] };

export function SalesOverTimeChart({ refreshKey = 0 }: { refreshKey?: number }) {
  const filter = useDateRange('last_30', refreshKey);
  const { range, invalid } = filter;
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
        const res = await fetch(getApiUrl(`/reports/sales-over-time?${qs.toString()}`));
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

  const points = data?.points || [];
  const monthly = data?.granularity === 'month';
  const summary = useMemo(() => {
    const total = points.reduce((s, p) => s + p.sales, 0);
    const best = points.reduce<Point | null>((b, p) => (!b || p.sales > b.sales ? p : b), null);
    return { total, avg: points.length ? total / points.length : 0, best };
  }, [points]);

  // "All time" has no from in the request; the server reports where it began.
  const tooltip = (
    <ChartTooltip
      cursor={monthly ? { fill: 'hsl(var(--muted))', opacity: 0.5 } : { stroke: 'hsl(var(--muted-foreground))', strokeWidth: 1, opacity: 0.4 }}
      content={({ active, payload }) => {
        if (!active || !payload?.length) return null;
        const p = payload[0].payload as Point;
        return (
          <DashboardTooltip
            title={p.fullLabel}
            rows={[{ label: 'Sales', value: formatPeso(p.sales), color: 'hsl(var(--primary))' }]}
          />
        );
      }}
    />
  );
  const xAxis = <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} minTickGap={24} />;
  const yAxis = <YAxis tickLine={false} axisLine={false} width={56} tickFormatter={formatPesoCompact} allowDecimals={false} />;

  const shownLabel = data && !range.from ? `${filter.label} (since ${data.points[0]?.label ?? data.from})` : filter.label;
  const dimmed = loading && !!data;

  return (
    <Card className="glass-card border-none shadow-sm h-full">
      <CardHeader className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1.5">
            <CardTitle>Sales Over Time</CardTitle>
            <CardDescription>
              {monthly ? 'Monthly' : 'Daily'} revenue · {shownLabel}
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            {dimmed && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
            <DateRangeFilter
              state={filter}
              presets={['this_week', 'last_7', 'this_month', 'last_month', 'last_30', 'last_90', 'this_year', 'all']}
            />
          </div>
        </div>
        {data && (
          <div className="flex flex-wrap gap-x-8 gap-y-2">
            <HeaderStat label="Total" value={formatPeso(summary.total)} />
            <HeaderStat label={monthly ? 'Monthly average' : 'Daily average'} value={formatPeso(summary.avg)} />
            <HeaderStat
              label={monthly ? 'Best month' : 'Best day'}
              value={summary.best && summary.best.sales > 0 ? summary.best.label : '—'}
              hint={summary.best && summary.best.sales > 0 ? formatPeso(summary.best.sales) : undefined}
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
        ) : (
          <div className={`transition-opacity ${dimmed ? 'opacity-50' : ''}`}>
            {error && <p className="mb-2 text-xs text-destructive">Refresh failed: {error}</p>}
            <ChartContainer config={chartConfig} className="h-[300px] w-full">
              {monthly ? (
                // Month totals are discrete amounts: bars, not a line implying a
                // trend between them.
                <BarChart accessibilityLayer data={points} margin={{ left: 0, right: 12, top: 8 }}>
                  <CartesianGrid vertical={false} />
                  {xAxis}
                  {yAxis}
                  {tooltip}
                  <Bar dataKey="sales" fill="var(--color-sales)" radius={[4, 4, 0, 0]} maxBarSize={40} />
                </BarChart>
              ) : (
                <AreaChart accessibilityLayer data={points} margin={{ left: 0, right: 12, top: 8 }}>
                  <defs>
                    <linearGradient id="fillSales" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="var(--color-sales)" stopOpacity={0.25} />
                      <stop offset="95%" stopColor="var(--color-sales)" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid vertical={false} />
                  {xAxis}
                  {yAxis}
                  {tooltip}
                  {/* monotone, not natural: a natural spline overshoots below ₱0 next to a zero-sales day */}
                  <Area
                    dataKey="sales"
                    type="monotone"
                    stroke="var(--color-sales)"
                    strokeWidth={2}
                    fill="url(#fillSales)"
                    dot={points.length <= 14 ? { r: 3, fill: 'var(--color-sales)' } : false}
                    activeDot={{ r: 4 }}
                  />
                </AreaChart>
              )}
            </ChartContainer>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
