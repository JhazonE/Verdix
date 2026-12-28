import { Fragment } from 'react';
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
import { flexRender, type Table as TanTable } from '@tanstack/react-table';
import { cn } from '@/lib/utils';
import { ProductTransactionHistory } from '@/components/reports/ProductTransactionHistory';
import type { SalesSourceFilter } from '@/lib/sales-source';
import type { ProductSalesData } from './by-product-types';

type Props = {
  table: TanTable<ProductSalesData>;
  isLoading: boolean;
  expandedRows: Set<string>;
  dateRange: DateRange | undefined;
  terminal: string;
  cashierFilter: string;
  referenceFilter: string;
  sourceFilter: SalesSourceFilter;
  toggleRow: (productId: string) => void;
};

const NUMERIC_COLS = ['unitsSold', 'totalDiscount', 'totalRevenue', 'totalCost', 'totalProfit'];

export function ByProductTable({
  table, isLoading, expandedRows, dateRange, terminal, cashierFilter, referenceFilter, sourceFilter, toggleRow,
}: Props) {
  return (
    <>
      {isLoading ? (
        <div className="flex items-center justify-center h-24 text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin mr-2" />
          Loading sales data...
        </div>
      ) : (
        <Table
          className="text-xs w-full"
          wrapperClassName="max-h-[530px] overflow-auto border rounded-md"
        >
          <TableHeader className="sticky top-0 z-30">
            {table.getHeaderGroups().map((hg) => (
              <TableRow key={hg.id} className="bg-primary hover:bg-primary border-b-0">
                {hg.headers.map((header) => (
                  <TableHead
                    key={header.id}
                    className={cn(
                      'bg-primary text-primary-foreground font-semibold',
                      header.column.id === 'expand' && 'w-[50px]',
                      NUMERIC_COLS.includes(header.column.id) && 'text-right'
                    )}
                  >
                    {header.isPlaceholder
                      ? null
                      : flexRender(header.column.columnDef.header, header.getContext())}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>

          <TableBody>
            {table.getRowModel().rows.length > 0 ? (
              table.getRowModel().rows.map((row, index) => (
                <Fragment key={row.original.product.id}>
                  <TableRow
                    className={cn(
                      'cursor-pointer hover:bg-accent',
                      index % 2 === 0 ? 'bg-background' : 'bg-muted/50'
                    )}
                    onClick={() => toggleRow(row.original.product.id)}
                  >
                    {row.getVisibleCells().map((cell) => (
                      <TableCell key={cell.id}>
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </TableCell>
                    ))}
                  </TableRow>

                  {expandedRows.has(row.original.product.id) && (
                    <ProductTransactionHistory
                      productId={row.original.product.id}
                      startDate={dateRange?.from ? format(dateRange.from, 'yyyy-MM-dd') : undefined}
                      endDate={dateRange?.to ? format(dateRange.to, 'yyyy-MM-dd') : undefined}
                      terminalId={terminal}
                      cashier={cashierFilter}
                      reference={referenceFilter}
                      source={sourceFilter}
                      colSpan={table.getVisibleLeafColumns().length}
                    />
                  )}
                </Fragment>
              ))
            ) : (
              <TableRow>
                <TableCell colSpan={table.getVisibleLeafColumns().length} className="text-center h-24">
                  No products found for the selected criteria.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      )}
    </>
  );
}
