'use client';

import { useState, useEffect, useCallback, type ReactNode } from 'react';
import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Package, ShoppingCart, AlertCircle, Boxes, Loader2, RefreshCw, CalendarRange, ChevronRight, TrendingUp, TrendingDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { getApiUrl } from '@/lib/api-config';
import { formatFiscalYear } from '@/lib/fiscal-utils';
import { SupplierScheduleCard } from './supplier-schedule-card';
import { HourlySalesChart } from './hourly-sales-chart';
import { TopSellersSection } from './top-sellers-section';
import { formatCount, formatPeso } from './chart-utils';
import { SalesOverTimeChart } from './sales-over-time-chart';
import { DateRangeFilter, rangeLabel, useDateRange, type DateRange } from './date-range-filter';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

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
  dimmed = false,
}: {
  title: string;
  value: string;
  sub: ReactNode;
  icon: ReactNode;
  tone?: 'default' | 'primary' | 'danger';
  action?: ReactNode;
  dimmed?: boolean;
}) {
  const danger = tone === 'danger';
  return (
    <Card
      className={`glass-card h-full transition-all duration-300 hover:shadow-md ${dimmed ? 'opacity-50' : ''} ${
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

type Summary = { revenue: number; transactions: number; itemsSold: number };
type SummaryResponse = { current: Summary; previous: Summary | null; previousRange: DateRange | null };

/** KPI figures for the filter's range, plus the comparison period's. */
function useSalesSummary(range: DateRange, invalid: boolean, refreshKey: number) {
  const [data, setData] = useState<SummaryResponse | null>(null);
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
        const res = await fetch(getApiUrl(`/reports/sales-summary?${qs.toString()}`));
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

  return { data, loading, error };
}

/**
 * "▲ 57.8% vs Nov 1 – Nov 10": the change against the comparison period. The
 * arrow and the sign carry the direction, so it never rests on colour alone.
 */
function Change({
  current,
  previous,
  against,
  format,
}: {
  current: number;
  previous?: number;
  against: DateRange | null;
  format: (n: number) => string;
}) {
  if (previous === undefined || !against) return null;
  const when = shortRange(against);
  // The full comparison, for anyone who hovers: the earlier figure itself.
  const title = `${rangeLabel(against)}: ${format(previous)}`;
  if (previous === 0) {
    return (
      <span className="text-muted-foreground" title={title}>
        {current === 0 ? `${when} had none either` : `${when} had no sales`}
      </span>
    );
  }
  const pct = ((current - previous) / Math.abs(previous)) * 100;
  if (Math.abs(pct) < 0.05) {
    return <span className="text-muted-foreground" title={title}>Same as {when}</span>;
  }
  const up = pct > 0;
  const Icon = up ? TrendingUp : TrendingDown;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1" title={title}>
      <span className={`inline-flex items-center gap-0.5 font-semibold ${up ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
        <Icon className="h-3 w-3" />
        {up ? '+' : '−'}
        {Math.abs(pct).toFixed(1)}%
      </span>
      <span className="text-muted-foreground">vs {when}</span>
    </span>
  );
}

/** "Nov 1–10", "Oct 1–31", "Nov 20", "Nov 24 – Dec 3"; the year only when it isn't this year. */
function shortRange({ from, to }: DateRange): string {
  if (!from || !to) return rangeLabel({ from, to });
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  const mon = (m: number) => MONTHS[m - 1];
  const year = fy === new Date().getFullYear() && ty === fy ? '' : `, ${ty}`;
  if (from === to) return `${mon(fm)} ${fd}${year}`;
  if (fy === ty && fm === tm) return `${mon(fm)} ${fd}–${td}${year}`;
  return `${mon(fm)} ${fd}${fy !== ty ? `, ${fy}` : ''} – ${mon(tm)} ${td}${year}`;
}

const formatQty = (n: number) => n.toLocaleString('en-PH', { maximumFractionDigits: 2 });

export default function DashboardPage() {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedFiscalYear, setSelectedFiscalYear] = useState<string>('current');
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const kpiFilter = useDateRange('this_month', refreshKey);
  const kpi = useSalesSummary(kpiFilter.range, kpiFilter.invalid, refreshKey);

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

  const { summary } = data || {};
  const hasFiscal = summary?.fiscalStartMonth !== 1;

  const cur = kpi.data?.current;
  const prev = kpi.data?.previous ?? undefined;
  const against = kpi.data?.previousRange ?? null;
  const avgSale = cur && cur.transactions > 0 ? cur.revenue / cur.transactions : 0;
  const kpiDimmed = kpi.loading && !!kpi.data;
  const show = (fmt: (n: number) => string, n?: number) => (n === undefined ? '…' : fmt(n));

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

      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold tracking-tight">Sales Summary</h2>
            <p className="text-sm text-muted-foreground">
              Revenue, transactions and items sold · <span className="font-medium text-foreground">{kpiFilter.label}</span>
            </p>
          </div>
          <div className="flex items-center gap-2">
            {kpiDimmed && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
            <DateRangeFilter
              state={kpiFilter}
              presets={['today', 'yesterday', 'this_week', 'last_7', 'this_month', 'last_month', 'last_30', 'last_90', 'this_year', 'all']}
            />
          </div>
        </div>
        {kpiFilter.invalid ? (
          <p className="text-sm text-destructive">The “From” date is after the “To” date.</p>
        ) : kpi.error ? (
          <p className="text-sm text-destructive">Failed to load the sales summary: {kpi.error}</p>
        ) : null}
        <div className={`grid gap-4 sm:grid-cols-2 ${hasFiscal ? 'xl:grid-cols-6' : 'xl:grid-cols-5'}`}>
          <StatCard
            title="Revenue"
            value={show(formatPeso, cur?.revenue)}
            tone="primary"
            dimmed={kpiDimmed}
            icon={<CurrencyIcon className="w-4 h-4" />}
            sub={cur && <Change current={cur.revenue} previous={prev?.revenue} against={against} format={formatPeso} />}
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
            value={show(formatCount, cur?.transactions)}
            dimmed={kpiDimmed}
            icon={<ShoppingCart className="w-4 h-4" />}
            sub={
              cur && (
                <>
                  {cur.transactions > 0 ? `Average ${formatPeso(avgSale)} per sale` : 'No sales in this period'}
                  <br />
                  <Change current={cur.transactions} previous={prev?.transactions} against={against} format={formatCount} />
                </>
              )
            }
          />

          <StatCard
            title="Items Sold"
            value={show(formatQty, cur?.itemsSold)}
            dimmed={kpiDimmed}
            icon={<Package className="w-4 h-4" />}
            sub={
              cur && (
                <>
                  Counted in base units (pieces)
                  <br />
                  <Change current={cur.itemsSold} previous={prev?.itemsSold} against={against} format={formatQty} />
                </>
              )
            }
          />

          <StatCard
            title="Products"
            value={formatCount(summary?.totalItems || 0)}
            icon={<Boxes className="w-4 h-4" />}
            sub="Right now · unique products in inventory"
          />

          <Link href="/reports/low-stock" className="block h-full">
            <StatCard
              title="Low Stock"
              value={formatCount(summary?.lowStockItems || 0)}
              tone="danger"
              icon={<AlertCircle className="w-4 h-4" />}
              sub={
                <span className="inline-flex items-center">
                  Right now · {(summary?.lowStockItems || 0) === 0 ? 'all stocked up' : 'need reordering'}
                  <ChevronRight className="ml-0.5 h-3 w-3" />
                </span>
              }
            />
          </Link>
        </div>
      </section>

      {/* Charts */}
      <div className="grid gap-4 xl:grid-cols-2">
        <SalesOverTimeChart refreshKey={refreshKey} />
        <HourlySalesChart refreshKey={refreshKey} />
      </div>

      <TopSellersSection refreshKey={refreshKey} />

      <SupplierScheduleCard />
    </div>
  );
}
