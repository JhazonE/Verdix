'use client';

import { useEffect, useState } from 'react';
import { format } from 'date-fns';
import type { DateRange } from 'react-day-picker';
import { Loader2 } from 'lucide-react';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { BackofficeBadge } from '@/components/sales-source';
import { bucketRange } from '@/lib/sales-date-bucket';
import type { SalesSourceFilter } from '@/lib/sales-source';

/** The report's filters, all of which the expanded rows must follow. */
export type ByDateDetailFilters = {
  interval: string;
  dateRange: DateRange | undefined;
  terminal: string;
  paymentType: string;
  sourceFilter: SalesSourceFilter;
};

type Props = {
  /** The row's `date`: a day, a month or an hour, depending on the interval. */
  bucket: string;
  filters: ByDateDetailFilters;
  formatDate: (dateString: string) => string;
  formatCurrency: (val: number) => string;
};

/** Rows drawn at once; a month can hold thousands of sales. */
const MAX_VISIBLE = 500;

/** The transactions behind one expanded Sales by Date row. */
export function ByDateTransactions({ bucket, filters, formatDate, formatCurrency }: Props) {
  const [transactions, setTransactions] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(false);

  const { interval, dateRange, terminal, paymentType, sourceFilter } = filters;
  const range = bucketRange(
    bucket,
    interval,
    dateRange?.from ? format(dateRange.from, 'yyyy-MM-dd') : undefined,
    dateRange?.to ? format(dateRange.to, 'yyyy-MM-dd') : undefined
  );
  const params = new URLSearchParams({ startDate: range.startDate, endDate: range.endDate });
  if (range.hour !== undefined) params.append('hour', String(range.hour));
  if (terminal && terminal !== 'all') params.append('terminalId', terminal);
  if (paymentType && paymentType !== 'all') params.append('paymentMethod', paymentType);
  if (sourceFilter !== 'all') params.append('source', sourceFilter);
  params.append('limit', String(MAX_VISIBLE));
  const queryString = params.toString();

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setIsLoading(true);
      setError(false);
      try {
        const res = await fetch(`/api/sales/transactions?${queryString}`);
        const result = await res.json();
        if (!res.ok || !result.success) throw new Error(result.error || `API error ${res.status}`);
        if (cancelled) return;
        setTransactions(result.data);
        setTotal(result.pagination?.totalRecords ?? result.data.length);
      } catch {
        if (!cancelled) setError(true);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };
    load();
    return () => { cancelled = true; };
  }, [queryString]);

  if (isLoading) {
    return (
      <div className="flex justify-center items-center h-20">
        <Loader2 className="h-6 w-6 animate-spin mr-2" />
        Loading transactions...
      </div>
    );
  }
  if (error || transactions.length === 0) {
    return (
      <div className="flex items-center justify-center h-20 text-muted-foreground bg-background/50 rounded border border-dashed">
        <span>
          {error
            ? 'Could not load the transactions. Close and reopen the row to try again.'
            : `No detailed transactions found for ${formatDate(bucket)}.`}
        </span>
      </div>
    );
  }
  return (
    <div className="border rounded-md bg-background">
      <Table className="text-xs">
        <TableHeader>
          <TableRow className="bg-muted hover:bg-muted">
            <TableHead className="h-8 py-1">SI No.</TableHead>
            <TableHead className="h-8 py-1">Cashier</TableHead>
            <TableHead className="h-8 py-1">Method</TableHead>
            <TableHead className="h-8 py-1 text-right">Total</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {transactions.map((tx: any) => (
            // Keyed by posTransactionId, not id: `id` is the sale_id, and a
            // return carries the sale_id of the sale it reverses.
            <TableRow key={tx.posTransactionId ?? tx.id} className="hover:bg-muted/50">
              <TableCell className="py-1">
                <span className="inline-flex items-center gap-1.5">
                  {tx.siNumber ? String(tx.siNumber).padStart(6, '0') : (tx.orderNumber ? String(tx.orderNumber).padStart(6, '0') : '-')}
                  <BackofficeBadge source={tx.transactionSource} />
                </span>
              </TableCell>
              <TableCell className="py-1">{tx.cashier}</TableCell>
              <TableCell className="py-1">{tx.paymentMethod}</TableCell>
              <TableCell className="py-1 text-right">{formatCurrency(tx.total)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {total > transactions.length && (
        <p className="px-4 py-2 text-xs text-muted-foreground">
          Showing the latest {transactions.length} of {total} transactions.
        </p>
      )}
    </div>
  );
}
