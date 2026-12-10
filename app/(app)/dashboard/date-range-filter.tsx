'use client';

import { useMemo, useState } from 'react';
import { format, parse } from 'date-fns';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DatePicker } from '@/components/ui/date-picker';
import { toLocalYmd } from '@/lib/fiscal-utils';

export type Preset =
  | 'today'
  | 'yesterday'
  | 'this_week'
  | 'last_7'
  | 'this_month'
  | 'last_month'
  | 'last_30'
  | 'last_90'
  | 'this_year'
  | 'all'
  | 'custom';

const PRESET_LABELS: Record<Preset, string> = {
  today: 'Today',
  yesterday: 'Yesterday',
  this_week: 'This week',
  last_7: 'Last 7 days',
  this_month: 'This month',
  last_month: 'Last month',
  last_30: 'Last 30 days',
  last_90: 'Last 90 days',
  this_year: 'This year',
  all: 'All time',
  custom: 'Custom range…',
};

export type DateRange = { from?: string; to?: string };

/** Inclusive local-date range for a preset; `{}` means all time. */
export function presetRange(preset: Exclude<Preset, 'custom'>, now = new Date()): DateRange {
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
    case 'this_week':
      // Week starts Monday.
      return { from: day(-((now.getDay() + 6) % 7)), to: today };
    case 'last_7':
      return { from: day(-6), to: today };
    case 'this_month':
      return { from: toLocalYmd(new Date(now.getFullYear(), now.getMonth(), 1)), to: today };
    case 'last_month':
      return {
        from: toLocalYmd(new Date(now.getFullYear(), now.getMonth() - 1, 1)),
        to: toLocalYmd(new Date(now.getFullYear(), now.getMonth(), 0)),
      };
    case 'last_30':
      return { from: day(-29), to: today };
    case 'last_90':
      return { from: day(-89), to: today };
    case 'this_year':
      return { from: toLocalYmd(new Date(now.getFullYear(), 0, 1)), to: today };
    case 'all':
      return {};
  }
}

const pretty = (ymd: string) => format(parse(ymd, 'yyyy-MM-dd', new Date()), 'MMM d, yyyy');

export function rangeLabel({ from, to }: DateRange): string {
  if (!from && !to) return 'all time';
  if (from && to) return from === to ? pretty(from) : `${pretty(from)} – ${pretty(to)}`;
  if (from) return `since ${pretty(from)}`;
  return `until ${pretty(to!)}`;
}

/**
 * State for one date filter. `refreshKey` re-evaluates the presets, so a
 * Refresh after midnight moves "today" forward.
 */
export function useDateRange(initial: Exclude<Preset, 'custom'>, refreshKey = 0) {
  const [preset, setPreset] = useState<Preset>(initial);
  const [customFrom, setCustomFrom] = useState(() => presetRange(initial).from || '');
  const [customTo, setCustomTo] = useState(() => toLocalYmd(new Date()));

  const range = useMemo<DateRange>(() => {
    if (preset !== 'custom') return presetRange(preset);
    return { from: customFrom || undefined, to: customTo || undefined };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset, customFrom, customTo, refreshKey]);

  const changePreset = (next: Preset) => {
    // Switching to Custom starts from the range that was on screen.
    if (next === 'custom' && preset !== 'custom') {
      const current = presetRange(preset);
      if (current.from) setCustomFrom(current.from);
      setCustomTo(current.to || toLocalYmd(new Date()));
    }
    setPreset(next);
  };

  return {
    preset,
    setPreset: changePreset,
    customFrom,
    setCustomFrom,
    customTo,
    setCustomTo,
    range,
    invalid: !!(range.from && range.to && range.from > range.to),
    label: rangeLabel(range),
  };
}

export type DateRangeState = ReturnType<typeof useDateRange>;

export function DateRangeFilter({ state, presets }: { state: DateRangeState; presets: Preset[] }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select value={state.preset} onValueChange={(v) => state.setPreset(v as Preset)}>
        <SelectTrigger className="h-8 w-[150px] text-xs bg-background">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {[...presets, 'custom' as const].map((p) => (
            <SelectItem key={p} value={p}>
              {PRESET_LABELS[p]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {state.preset === 'custom' && (
        <>
          <DatePicker value={state.customFrom} onChange={state.setCustomFrom} placeholder="From" className="w-[140px]" />
          <span className="text-xs text-muted-foreground">to</span>
          <DatePicker value={state.customTo} onChange={state.setCustomTo} placeholder="To" className="w-[140px]" />
        </>
      )}
    </div>
  );
}
