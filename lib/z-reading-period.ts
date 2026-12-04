/**
 * The two figures a Z-reading's renderers must agree on: the accumulated sales
 * and where the reading's period began. Pure and client-safe — used by the
 * on-screen preview and both printer generators.
 */
import { format } from 'date-fns';

/** "Present Sales": every reading filed before this one, plus this period. */
export function accumulatedSales(data: { previousReading?: number; netSales?: number }): number {
  const cents = Math.round((Number(data.previousReading) || 0) * 100)
    + Math.round((Number(data.netSales) || 0) * 100);
  return cents / 100;
}

/**
 * "Start:" — the previous reading's time, or the first transaction when there is
 * no previous reading (the API supplies either). Never a made-up opening hour.
 */
export function periodStartLabel(start?: string | Date | null): string {
  if (!start) return 'N/A';
  const date = new Date(start);
  return Number.isNaN(date.getTime()) ? 'N/A' : format(date, 'MM/dd/yy h:mm a');
}

/** "Total VAT Adj.": VAT removed from statutory exempt sales plus VAT on returns. */
export function totalVatAdjustment(data: { vatAdjustment?: number; vatOnReturns?: number }): number {
  const cents = Math.round((Number(data.vatAdjustment) || 0) * 100)
    + Math.round((Number(data.vatOnReturns) || 0) * 100);
  return cents / 100;
}
