'use client';

import { useEffect, useMemo, useState } from 'react';
import { format, parse } from 'date-fns';
import { Loader2 } from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DatePicker } from '@/components/ui/date-picker';
import { getApiUrl } from '@/lib/api-config';
import { toLocalYmd } from '@/lib/fiscal-utils';
import { TopSellingProductsChart } from './top-selling-products-chart';
import { SalesByCategoryChart } from './sales-by-category-chart';

type Preset =
  | 'today'
  | 'yesterday'
  | 'this_week'
  | 'this_month'
  | 'last_month'
  | 'last_30'
  | 'this_year'
  | 'all'
  | 'custom';

const PRESETS: { value: Preset; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'this_week', label: 'This week' },
  { value: 'this_month', label: 'This month' },
  { value: 'last_month', label: 'Last month' },
  { value: 'last_30', label: 'Last 30 days' },
  { value: 'this_year', label: 'This year' },
  { value: 'all', label: 'All time' },
  { value: 'custom', label: 'Custom range…' },
];

/** Inclusive local-date range for a preset; `{}` means all time. */
function presetRange(preset: Exclude<Preset, 'custom'>, now = new Date()): { from?: string; to?: string } {
  const day = (offset: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() + offset);
    return toLocalYmd(d);
  };
  const today = toLocalYmd(now);
  switch (preset) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday':
      return { from: day(-1), to: day(-1) };
    case 'this_week': {
      // Week starts Monday.
      const sinceMonday = (now.getDay() + 6) % 7;
      return { from: day(-sinceMonday), to: today };
    }
    case 'this_month':
      return { from: toLocalYmd(new Date(now.getFullYear(), now.getMonth(), 1)), to: today };
    case 'last_month':
      return {
        from: toLocalYmd(new Date(now.getFullYear(), now.getMonth() - 1, 1)),
        to: toLocalYmd(new Date(now.getFullYear(), now.getMonth(), 0)),
      };
    case 'last_30':
      return { from: day(-29), to: today };
    case 'this_year':
      return { from: toLocalYmd(new Date(now.getFullYear(), 0, 1)), to: today };
    case 'all':
      return {};
  }
}

const pretty = (ymd: string) => format(parse(ymd, 'yyyy-MM-dd', new Date()), 'MMM d, yyyy');

function rangeLabel(from?: string, to?: string): string {
  if (!from && !to) return 'all time';
  if (from && to) return from === to ? pretty(from) : `${pretty(from)} – ${pretty(to)}`;
  if (from) return `since ${pretty(from)}`;
  return `until ${pretty(to!)}`;
}

type Data = { topProducts: { name: string; sales: number }[]; salesByCategory: { name: string; value: number }[] };

/**
 * Top Selling Products and Sales by Category under ONE date filter, so the two
 * lists always describe the same period.
 */
export function TopSellersSection({ refreshKey = 0 }: { refreshKey?: number }) {
  const [preset, setPreset] = useState<Preset>('this_month');
  const [customFrom, setCustomFrom] = useState(() => presetRange('this_month').from || '');
  const [customTo, setCustomTo] = useState(() => toLocalYmd(new Date()));
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const range = useMemo(() => {
    if (preset !== 'custom') return presetRange(preset);
    return { from: customFrom || undefined, to: customTo || undefined };
    // refreshKey: a refresh after midnight must move "today" forward.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset, customFrom, customTo, refreshKey]);

  const invalid = !!(range.from && range.to && range.from > range.to);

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

  const label = rangeLabel(range.from, range.to);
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
        <div className="flex flex-wrap items-center gap-2">
          {loading && data && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
          <Select value={preset} onValueChange={(v) => setPreset(v as Preset)}>
            <SelectTrigger className="h-8 w-[160px] text-xs bg-background">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PRESETS.map((p) => (
                <SelectItem key={p.value} value={p.value}>
                  {p.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {preset === 'custom' && (
            <>
              <DatePicker value={customFrom} onChange={setCustomFrom} placeholder="From" className="w-[150px]" />
              <span className="text-xs text-muted-foreground">to</span>
              <DatePicker value={customTo} onChange={setCustomTo} placeholder="To" className="w-[150px]" />
            </>
          )}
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
