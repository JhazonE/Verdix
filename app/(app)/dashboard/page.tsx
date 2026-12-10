'use client';

import { useState, useEffect, useCallback, useMemo, type ReactNode } from 'react';
import Link from 'next/link';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ChartContainer, ChartTooltip } from '@/components/ui/chart';
import { CartesianGrid, XAxis, YAxis, Area, AreaChart } from 'recharts';
import { Package, ShoppingCart, AlertCircle, Boxes, Loader2, RefreshCw, CalendarRange, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { getApiUrl } from '@/lib/api-config';
import { formatFiscalYear } from '@/lib/fiscal-utils';
import type { ChartConfig } from '@/components/ui/chart';
import { SupplierScheduleCard } from './supplier-schedule-card';
import { HourlySalesChart } from './hourly-sales-chart';
import { TopSellingProductsChart } from './top-selling-products-chart';
import { SalesByCategoryChart } from './sales-by-category-chart';
import { DashboardTooltip, HeaderStat, formatCount, formatPeso, formatPesoCompact } from './chart-utils';

const salesChartConfig = {
  sales: { label: 'Sales', color: 'hsl(var(--primary))' },
} satisfies ChartConfig;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

type DayPoint = { date: string; fullDate?: string; sales: number };

function CurrencyIcon({ className }: { className?: string }) {
  return (
    <span className={`font-bold ${className}`} style={{ fontSize: '1em', lineHeight: 1 }}>
      ₱
    </span>
  );
}

function StatCard({
  title,
  value,
  sub,
  icon,
  tone = 'default',
  action,
}: {
  title: string;
  value: string;
  sub: ReactNode;
  icon: ReactNode;
  tone?: 'default' | 'primary' | 'danger';
  action?: ReactNode;
}) {
  const danger = tone === 'danger';
  return (
    <Card
      className={`glass-card h-full transition-all duration-300 hover:shadow-md ${
        danger ? 'border-destructive/20 bg-destructive/5 hover:bg-destructive/10' : ''
      }`}
    >
      <CardHeader className="flex flex-row items-center justify-between gap-2 pb-2 space-y-0">
        <CardTitle className={`text-sm font-medium ${danger ? 'text-destructive' : 'text-muted-foreground'}`}>
          {title}
        </CardTitle>
        {action ?? (
          <div
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${
              danger ? 'bg-destructive/10 text-destructive' : tone === 'primary' ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'
            }`}
          >
            {icon}
          </div>
        )}
      </CardHeader>
      <CardContent>
        <div className={`text-2xl font-bold break-words ${danger ? 'text-destructive' : ''}`}>{value}</div>
        <div className={`mt-1 text-xs ${danger ? 'text-destructive/80 font-medium' : 'text-muted-foreground'}`}>{sub}</div>
      </CardContent>
    </Card>
  );
}

export default function DashboardPage() {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedFiscalYear, setSelectedFiscalYear] = useState<string>('current');
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const fetchData = useCallback(async () => {
    setError(null);
    try {
      const fyParam = selectedFiscalYear !== 'current' ? `?fiscalYear=${selectedFiscalYear}` : '';
      const res = await fetch(getApiUrl(`/reports/stats${fyParam}`));
      if (!res.ok) {
        // Prefer the server-provided message (e.g. "Database unavailable")
        // over a generic status string.
        let message = `Request failed (${res.status})`;
        try {
          const body = await res.json();
          if (body?.error) message = body.error;
        } catch {
          // response had no JSON body; keep the status-based message
        }
        throw new Error(message);
      }
      setData(await res.json());
      setUpdatedAt(new Date());
    } catch (err: any) {
      console.error('Failed to fetch dashboard data:', err);
      setError(err?.message || 'Failed to load dashboard data.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [selectedFiscalYear]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const refresh = () => {
    setRefreshing(true);
    setRefreshKey((k) => k + 1);
    fetchData();
  };

  const salesByDay: DayPoint[] = data?.salesByDay || [];
  const trend = useMemo(() => {
    const total = salesByDay.reduce((s, d) => s + d.sales, 0);
    const best = salesByDay.reduce<DayPoint | null>((b, d) => (!b || d.sales > b.sales ? d : b), null);
    return { total, avg: salesByDay.length ? total / salesByDay.length : 0, best };
  }, [salesByDay]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-screen">
        <Loader2 className="h-8 w-8 animate-spin" />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="flex flex-col items-center justify-center h-screen gap-4 text-center px-4">
        <AlertCircle className="h-10 w-10 text-destructive" />
        <div className="space-y-1">
          <h2 className="text-lg font-semibold">Failed to load dashboard</h2>
          <p className="text-sm text-muted-foreground max-w-md">{error}</p>
        </div>
        <Button onClick={refresh} variant="outline">
          <RefreshCw className="mr-2 h-4 w-4" />
          Retry
        </Button>
      </div>
    );
  }

  const { topProducts, salesByCategory, summary } = data || {};
  const hasFiscal = summary?.fiscalStartMonth !== 1;

  const now = new Date();
  const monthName = now.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const monthRange = `${MONTHS[now.getMonth()]} 1 – ${MONTHS[now.getMonth()]} ${now.getDate()}`;
  const revenueMonth = summary?.totalRevenueMonth || 0;
  const salesMonth = summary?.totalSalesMonth || 0;
  const avgSale = salesMonth > 0 ? revenueMonth / salesMonth : 0;

  return (
    <div className="flex flex-col gap-6 animate-fade-in p-1">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Dashboard</h1>
          <p className="text-muted-foreground">Overview of your business performance.</p>
        </div>
        <div className="flex items-center gap-2">
          {error && <span className="text-xs text-destructive">Refresh failed: {error}</span>}
          {updatedAt && (
            <span className="text-sm text-muted-foreground bg-muted/50 px-3 py-1 rounded-full border">
              Updated {updatedAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
            </span>
          )}
          <Button variant="outline" size="sm" onClick={refresh} disabled={refreshing}>
            <RefreshCw className={`mr-2 h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        </div>
      </div>

      <div className={`grid gap-4 sm:grid-cols-2 ${hasFiscal ? 'xl:grid-cols-6' : 'xl:grid-cols-5'}`}>
        <StatCard
          title="Revenue"
          value={formatPeso(revenueMonth)}
          tone="primary"
          icon={<CurrencyIcon className="w-4 h-4" />}
          sub={
            <>
              This month · {monthRange}
              <br />
              All time {formatPeso(summary?.totalRevenueAllTime || 0)}
            </>
          }
        />

        {hasFiscal && (
          <StatCard
            title={selectedFiscalYear === 'current' ? 'Fiscal YTD' : 'Fiscal Year'}
            value={formatPeso(summary?.totalRevenueFiscalYTD || 0)}
            icon={<CalendarRange className="w-4 h-4" />}
            action={
              <Select value={selectedFiscalYear} onValueChange={setSelectedFiscalYear}>
                <SelectTrigger className="h-7 w-[130px] text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="current">Current (YTD)</SelectItem>
                  {(summary?.availableFiscalYears || []).map((fy: number) => (
                    <SelectItem key={fy} value={fy.toString()}>
                      {formatFiscalYear(fy, summary?.fiscalStartMonth)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            }
            sub={
              selectedFiscalYear === 'current'
                ? `Since ${MONTHS[summary?.fiscalStartMonth - 1]} 1, ${summary?.fiscalYear}`
                : formatFiscalYear(summary?.fiscalYear, summary?.fiscalStartMonth)
            }
          />
        )}

        <StatCard
          title="Transactions"
          value={formatCount(salesMonth)}
          icon={<ShoppingCart className="w-4 h-4" />}
          sub={
            <>
              This month · {monthRange}
              <br />
              {salesMonth > 0 ? `Average ${formatPeso(avgSale)} per sale` : `No sales yet in ${monthName}`}
            </>
          }
        />

        <StatCard
          title="Items Sold"
          value={formatCount(summary?.productsSoldMonth || 0)}
          icon={<Package className="w-4 h-4" />}
          sub={
            <>
              This month · {monthRange}
              <br />
              Counted in base units (pieces)
            </>
          }
        />

        <StatCard
          title="Products"
          value={formatCount(summary?.totalItems || 0)}
          icon={<Boxes className="w-4 h-4" />}
          sub="Unique products in inventory"
        />

        <Link href="/reports/low-stock" className="block h-full">
          <StatCard
            title="Low Stock"
            value={formatCount(summary?.lowStockItems || 0)}
            tone="danger"
            icon={<AlertCircle className="w-4 h-4" />}
            sub={
              <span className="inline-flex items-center">
                {(summary?.lowStockItems || 0) === 0 ? 'All stocked up' : 'Need reordering — view list'}
                <ChevronRight className="ml-0.5 h-3 w-3" />
              </span>
            }
          />
        </Link>
      </div>

      {/* Charts */}
      <div className="grid gap-4 lg:grid-cols-7">
        <div className="lg:col-span-4">
          <Card className="glass-card border-none shadow-sm h-full">
            <CardHeader>
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1.5">
                  <CardTitle>Sales Over Time</CardTitle>
                  <CardDescription>Daily revenue · last 30 days</CardDescription>
                </div>
                <div className="flex gap-6">
                  <HeaderStat label="30-day total" value={formatPeso(trend.total)} />
                  <HeaderStat label="Daily average" value={formatPeso(trend.avg)} />
                  <HeaderStat
                    label="Best day"
                    value={trend.best && trend.best.sales > 0 ? trend.best.date : '—'}
                    hint={trend.best && trend.best.sales > 0 ? formatPeso(trend.best.sales) : undefined}
                  />
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <ChartContainer config={salesChartConfig} className="h-[300px] w-full">
                <AreaChart accessibilityLayer data={salesByDay} margin={{ left: 0, right: 12, top: 8 }}>
                  <defs>
                    <linearGradient id="fillSales" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="var(--color-sales)" stopOpacity={0.25} />
                      <stop offset="95%" stopColor="var(--color-sales)" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="date" tickLine={false} axisLine={false} tickMargin={8} minTickGap={24} />
                  <YAxis tickLine={false} axisLine={false} width={56} tickFormatter={formatPesoCompact} allowDecimals={false} />
                  <ChartTooltip
                    cursor={{ stroke: 'hsl(var(--muted-foreground))', strokeWidth: 1, opacity: 0.4 }}
                    content={({ active, payload }) => {
                      if (!active || !payload?.length) return null;
                      const p = payload[0].payload as DayPoint;
                      return (
                        <DashboardTooltip
                          title={p.fullDate || p.date}
                          rows={[{ label: 'Sales', value: formatPeso(p.sales), color: 'hsl(var(--primary))' }]}
                        />
                      );
                    }}
                  />
                  {/* monotone, not natural: a natural spline overshoots below ₱0 next to a zero-sales day */}
                  <Area
                    dataKey="sales"
                    type="monotone"
                    stroke="var(--color-sales)"
                    strokeWidth={2}
                    fill="url(#fillSales)"
                    activeDot={{ r: 4 }}
                  />
                </AreaChart>
              </ChartContainer>
            </CardContent>
          </Card>
        </div>
        <div className="lg:col-span-3">
          <TopSellingProductsChart data={topProducts} />
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-7">
        <div className="lg:col-span-4">
          <HourlySalesChart refreshKey={refreshKey} />
        </div>
        <div className="lg:col-span-3">
          <SalesByCategoryChart data={salesByCategory} />
        </div>
      </div>

      <SupplierScheduleCard />
    </div>
  );
}
