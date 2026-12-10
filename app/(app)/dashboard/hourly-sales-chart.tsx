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

const chartConfig = {
  sales: { label: 'Sales', color: 'hsl(var(--primary))' },
} satisfies ChartConfig;

type HourlyRow = { hour: string; sales: number; count: number };
type Point = { hour: number; label: string; sales: number; count: number };

// Hours always shown even on a quiet day, so the axis reads as a store day
// rather than collapsing to the one hour that had a sale.
const DEFAULT_OPEN = 8;
const DEFAULT_CLOSE = 20;

export function HourlySalesChart({ refreshKey = 0 }: { refreshKey?: number }) {
  const [data, setData] = useState<HourlyRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function fetchData() {
      try {
        const res = await fetch(getApiUrl('/sales/hourly'));
        if (!res.ok) throw new Error('Failed to fetch hourly sales');
        const result = await res.json();
        if (!result.success) throw new Error(result.error || 'Failed to load data');
        if (!cancelled) {
          setData(result.data);
          setError(null);
        }
      } catch (err: any) {
        if (!cancelled) setError(err.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    fetchData();
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  const { points, total, transactions, peak } = useMemo(() => {
    const all: Point[] = data.map((r) => {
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

  return (
    <Card className="glass-card border-none shadow-sm h-full">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <CardTitle>Hourly Sales</CardTitle>
            <CardDescription>Today, by hour</CardDescription>
          </div>
          {!loading && !error && (
            <div className="flex gap-6">
              <HeaderStat label="Today" value={formatPeso(total)} />
              <HeaderStat label="Transactions" value={formatCount(transactions)} />
              <HeaderStat
                label="Peak hour"
                value={peak && peak.sales > 0 ? peak.label : '—'}
                hint={peak && peak.sales > 0 ? formatPeso(peak.sales) : undefined}
              />
            </div>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="h-[300px] flex items-center justify-center">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
          </div>
        ) : error ? (
          <div className="h-[300px] flex items-center justify-center text-sm text-destructive">{error}</div>
        ) : total === 0 && transactions === 0 ? (
          <div className="h-[300px] flex flex-col items-center justify-center gap-1 text-center">
            <p className="text-sm font-medium">No sales yet today</p>
            <p className="text-xs text-muted-foreground">Each hour's sales will appear here as they come in.</p>
          </div>
        ) : (
          <ChartContainer config={chartConfig} className="h-[300px] w-full">
            <BarChart accessibilityLayer data={points} margin={{ left: 0, right: 8, top: 8 }}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} interval="preserveStartEnd" minTickGap={8} />
              <YAxis
                tickLine={false}
                axisLine={false}
                width={56}
                tickFormatter={formatPesoCompact}
                allowDecimals={false}
              />
              <ChartTooltip
                cursor={{ fill: 'hsl(var(--muted))', opacity: 0.5 }}
                content={({ active, payload }) => {
                  if (!active || !payload?.length) return null;
                  const p = payload[0].payload as Point;
                  return (
                    <DashboardTooltip
                      title={`${p.label} – ${formatHour(p.hour + 1)}`}
                      rows={[
                        { label: 'Sales', value: formatPeso(p.sales), color: 'hsl(var(--primary))' },
                        { label: 'Transactions', value: formatCount(p.count) },
                      ]}
                    />
                  );
                }}
              />
              <Bar dataKey="sales" fill="var(--color-sales)" radius={[4, 4, 0, 0]} maxBarSize={36} />
            </BarChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  );
}
