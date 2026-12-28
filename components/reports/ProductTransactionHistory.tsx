'use client';

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils';
import {
  detailCells,
  fetchProductTransactionDetail,
  type ProductTransactionLine,
} from '@/lib/product-transaction-export';
import type { SalesSourceFilter } from '@/lib/sales-source';
import { BackofficeBadge } from '@/components/sales-source';

/** Rows drawn at once; a fast mover over a long range can have thousands. */
const MAX_VISIBLE = 500;

type Props = {
  productId: string;
  /** yyyy-MM-dd; omitted when the caller has no date filter. */
  startDate?: string;
  endDate?: string;
  /** Pass only when a terminal filter is active; 'all' is treated as unset. */
  terminalId?: string;
  /** The parent report's Source and Tax Type, so the lines sum to its row. */
  source?: SalesSourceFilter;
  taxType?: string;
  cashier?: string;
  reference?: string;
  /** Columns in the parent table, so the detail row spans the full width. */
  colSpan: number;
};

/**
 * The expanded detail row under a product in a sales-by-product table: every
 * transaction that sold this product in range, with the cost and profit of
 * each line. The Total Cost and Profit columns sum to the Cost and Profit
 * shown on the product row above, which is the point of showing them.
 */
export function ProductTransactionHistory({
  productId, startDate, endDate, terminalId, source, taxType, cashier, reference, colSpan,
}: Props) {
  const [transactions, setTransactions] = useState<ProductTransactionLine[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      setIsLoading(true);
      setError(null);
      try {
        // The same request the export makes, so the two cannot disagree.
        const { byProduct } = await fetchProductTransactionDetail({
          productId, startDate, endDate, terminalId, source, taxType, cashier, reference,
        });
        if (cancelled) return;
        // Arrives oldest first (the export reads as a ledger); newest first here.
        setTransactions([...(byProduct.get(productId) || [])].reverse());
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Could not load transactions.');
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    load();
    return () => { cancelled = true; };
  }, [productId, startDate, endDate, terminalId, source, taxType, cashier, reference]);

  return (
    <TableRow className="bg-muted/30 hover:bg-muted/30">
      <TableCell colSpan={colSpan} className="p-0">
        <div className="p-4 pl-12">
          <h4 className="font-semibold mb-2 text-xs">Transaction History</h4>

          {isLoading ? (
            <div className="flex items-center gap-2 text-xs text-muted-foreground py-2">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading transactions...
            </div>
          ) : error ? (
            <div className="text-xs text-red-600 py-2">{error}</div>
          ) : (
            <div className="overflow-x-auto border rounded-md bg-background">
              <Table className="text-xs">
                <TableHeader>
                  <TableRow className="bg-muted hover:bg-muted">
                    <TableHead className="font-semibold">Date</TableHead>
                    <TableHead className="font-semibold">SI No.</TableHead>
                    <TableHead className="font-semibold">Customer</TableHead>
                    <TableHead className="font-semibold text-right">Qty</TableHead>
                    <TableHead className="font-semibold text-right">Price</TableHead>
                    <TableHead className="font-semibold text-right">Cost Price</TableHead>
                    <TableHead className="font-semibold text-right">Total</TableHead>
                    <TableHead className="font-semibold text-right">Total Cost</TableHead>
                    <TableHead className="font-semibold text-right">Profit</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {transactions.length > 0 ? (
                    transactions.slice(0, MAX_VISIBLE).map((tx, index) => {
                      const [date, siNo, customer, ...figures] = detailCells(tx);
                      return (
                        // Index key: a sale and its return share every id, and
                        // the list is only ever replaced whole.
                        <TableRow key={index} className="hover:bg-muted/50 border-0">
                          <TableCell>{date}</TableCell>
                          <TableCell>
                            {siNo}
                            <BackofficeBadge source={tx.source} className="ml-1.5" />
                          </TableCell>
                          <TableCell>{customer}</TableCell>
                          {figures.map((value, i) => (
                            <TableCell
                              key={i}
                              className={cn(
                                'text-right',
                                i === figures.length - 1 &&
                                  (tx.profit < 0 ? 'font-medium text-red-600' : 'font-medium text-green-600')
                              )}
                            >
                              {value}
                            </TableCell>
                          ))}
                        </TableRow>
                      );
                    })
                  ) : (
                    <TableRow>
                      <TableCell colSpan={9} className="text-center text-muted-foreground py-4">
                        No transaction details available.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
              {transactions.length > MAX_VISIBLE && (
                <p className="px-4 py-2 text-xs text-muted-foreground">
                  Showing the latest {MAX_VISIBLE} of {transactions.length}. Export the report for all of them.
                </p>
              )}
            </div>
          )}
        </div>
      </TableCell>
    </TableRow>
  );
}
