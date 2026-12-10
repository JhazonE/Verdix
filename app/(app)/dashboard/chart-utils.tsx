'use client';

import { formatCurrency } from '@/lib/utils';

/** Full peso amount with centavos: ₱12,345.60 */
export const formatPeso = (value: number) => formatCurrency(value);

/** Short peso amount for axis ticks: ₱950, ₱12.3k, ₱1.2M */
export function formatPesoCompact(value: number): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}₱${trim(abs / 1_000_000)}M`;
  if (abs >= 1_000) return `${sign}₱${trim(abs / 1_000)}k`;
  return `${sign}₱${Math.round(abs)}`;
}

function trim(n: number) {
  return n >= 100 ? Math.round(n).toString() : n.toFixed(1).replace(/\.0$/, '');
}

export const formatCount = (value: number) => Math.round(value || 0).toLocaleString('en-PH');

/** "13:00" -> "1 PM" */
export function formatHour(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  const suffix = h < 12 ? 'AM' : 'PM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12} ${suffix}`;
}

type TooltipRow = { label: string; value: string; color?: string };

/** Tooltip card shared by the dashboard charts: a heading and label/value rows. */
export function DashboardTooltip({ title, rows }: { title: string; rows: TooltipRow[] }) {
  return (
    <div className="rounded-lg border border-border/50 bg-background px-3 py-2 text-xs shadow-xl min-w-[10rem]">
      <div className="font-medium mb-1.5">{title}</div>
      <div className="grid gap-1">
        {rows.map((r) => (
          <div key={r.label} className="flex items-center justify-between gap-4">
            <span className="flex items-center gap-1.5 text-muted-foreground">
              {r.color && <span className="h-2.5 w-2.5 rounded-[2px]" style={{ background: r.color }} />}
              {r.label}
            </span>
            <span className="font-mono font-medium tabular-nums text-foreground">{r.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Small "label: value" figure shown in a chart card's header. */
export function HeaderStat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex flex-col">
      <span className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</span>
      <span className="text-base font-semibold leading-tight">{value}</span>
      {hint && <span className="text-[11px] text-muted-foreground">{hint}</span>}
    </div>
  );
}

export type RankedItem = { name: string; value: number };

/**
 * A ranked list with a thin bar per row — every name and amount is printed in
 * full, so nothing depends on hovering or on a label fitting inside a bar.
 * Rows past `maxRows` are folded into one "Other" row so the total still adds up.
 */
export function RankedBarList({
  items,
  maxRows,
  showShare = false,
}: {
  items: RankedItem[];
  maxRows: number;
  showShare?: boolean;
}) {
  const sorted = [...items].sort((a, b) => b.value - a.value);
  let rows: (RankedItem & { other?: number })[] = sorted.slice(0, maxRows);
  const rest = sorted.slice(maxRows);
  if (rest.length > 0) {
    rows = [
      ...rows,
      { name: `Other (${rest.length})`, value: rest.reduce((s, r) => s + r.value, 0), other: rest.length },
    ];
  }
  const total = sorted.reduce((s, r) => s + r.value, 0);
  const max = Math.max(...rows.map((r) => r.value), 0);

  return (
    <ol className="space-y-3">
      {rows.map((row, i) => {
        const width = max > 0 ? Math.max(0, (row.value / max) * 100) : 0;
        const share = total > 0 ? (row.value / total) * 100 : 0;
        return (
          <li key={row.name} className="space-y-1">
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="flex min-w-0 items-baseline gap-2">
                <span className="w-5 shrink-0 text-right text-xs font-semibold text-muted-foreground tabular-nums">
                  {row.other ? '' : `${i + 1}.`}
                </span>
                <span className={`truncate ${row.other ? 'text-muted-foreground italic' : 'font-medium'}`} title={row.name}>
                  {row.name}
                </span>
              </span>
              <span className="flex shrink-0 items-baseline gap-2">
                <span className="font-semibold tabular-nums">{formatPeso(row.value)}</span>
                {showShare && (
                  <span className="w-12 text-right text-xs text-muted-foreground tabular-nums">{share.toFixed(1)}%</span>
                )}
              </span>
            </div>
            <div className="ml-7 h-2 rounded-full bg-muted">
              <div
                className={`h-2 rounded-full ${row.other ? 'bg-muted-foreground/40' : 'bg-primary'}`}
                style={{ width: `${width}%` }}
              />
            </div>
          </li>
        );
      })}
    </ol>
  );
}
