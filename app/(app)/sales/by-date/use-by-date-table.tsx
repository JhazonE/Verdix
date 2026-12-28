'use client';

import { useState, useMemo } from 'react';
import {
  useReactTable,
  getCoreRowModel,
  getSortedRowModel,
  type ColumnDef,
  type SortingState,
  type VisibilityState,
} from '@tanstack/react-table';
import { ChevronDown, ChevronUp, ArrowUp, ArrowDown, ArrowUpDown } from 'lucide-react';
import type { SalesData } from './by-date-types';

type TableParams = {
  filteredSalesData: SalesData[];
  totalPages: number;
  formatDate: (dateString: string) => string;
  formatCurrency: (val: number) => string;
  terminal: string;
  interval: string;
};

function SortBtn({ column, children }: { column: any; children: React.ReactNode }) {
  return (
    <button
      onClick={() => column.toggleSorting(column.getIsSorted() === 'asc')}
      className="flex items-center gap-1 text-primary-foreground hover:bg-primary/80 px-1 py-0.5 rounded"
    >
      {children}
      {column.getIsSorted() === 'asc' ? (
        <ArrowUp className="h-3 w-3" />
      ) : column.getIsSorted() === 'desc' ? (
        <ArrowDown className="h-3 w-3" />
      ) : (
        <ArrowUpDown className="h-3 w-3 opacity-50" />
      )}
    </button>
  );
}

export { SortBtn };

export function useByDateTable({ filteredSalesData, totalPages, formatDate, formatCurrency, terminal, interval }: TableParams) {
  const [expandedRows, setExpandedRows] = useState<Set<string>>(new Set());
  const [sorting, setSorting] = useState<SortingState>([]);
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});

  const toggleRowExpansion = (date: string) => {
    setExpandedRows((prev) => {
      const next = new Set(prev);
      if (next.has(date)) {
        next.delete(date);
      } else {
        next.add(date);
      }
      return next;
    });
  };

  const columns = useMemo<ColumnDef<SalesData>[]>(
    () => [
      {
        id: 'expand',
        header: '',
        cell: ({ row }) => (
          // No handler: the click bubbles to the row, which toggles it. Handling
          // it here as well toggled twice, so the arrow did nothing.
          <button
            type="button"
            className="text-muted-foreground hover:text-primary"
          >
            {expandedRows.has(row.original.date) ? (
              <ChevronUp className="h-4 w-4" />
            ) : (
              <ChevronDown className="h-4 w-4" />
            )}
          </button>
        ),
        enableSorting: false,
        enableHiding: false,
      },
      {
        id: 'date',
        accessorKey: 'date',
        header: ({ column }) => <SortBtn column={column}>Date</SortBtn>,
        cell: ({ getValue }) => (
          <span className="font-medium">{formatDate(getValue() as string)}</span>
        ),
      },
      {
        id: 'terminal',
        header: 'Terminal',
        cell: () => terminal === 'all' ? 'All' : terminal,
        enableSorting: false,
      },
      {
        id: 'orRange',
        header: 'SI No. Range',
        cell: ({ row }) =>
          row.original.startOR && row.original.endOR ? (
            <div className="flex flex-col text-xs text-muted-foreground">
              <span>{row.original.startOR}</span>
              <span>{row.original.endOR}</span>
            </div>
          ) : '-',
        enableSorting: false,
      },
      {
        // How much of the row was a back-office sales invoice (already inside
        // Revenue and the transaction count, shown so it is not invisible).
        id: 'backoffice',
        header: 'Backoffice',
        cell: ({ row }) =>
          (row.original.backofficeCount ?? 0) > 0 ? (
            <div className="flex flex-col text-xs">
              <span className="text-blue-700 font-medium">{formatCurrency(row.original.backofficeRevenue ?? 0)}</span>
              <span className="text-muted-foreground">{row.original.backofficeCount} invoice{row.original.backofficeCount === 1 ? '' : 's'}</span>
            </div>
          ) : '-',
        enableSorting: false,
      },
      {
        id: 'totalDiscount',
        accessorKey: 'totalDiscount',
        header: ({ column }) => <SortBtn column={column}>Discount</SortBtn>,
        cell: ({ getValue }) => <span className="text-right block">{formatCurrency(getValue() as number)}</span>,
      },
      {
        id: 'totalRevenue',
        accessorKey: 'totalRevenue',
        header: ({ column }) => <SortBtn column={column}>Revenue</SortBtn>,
        cell: ({ getValue }) => <span className="text-right block font-bold">{formatCurrency(getValue() as number)}</span>,
      },
      {
        id: 'vatableSales',
        accessorKey: 'vatableSales',
        header: ({ column }) => <SortBtn column={column}>Vatable</SortBtn>,
        cell: ({ getValue }) => <span className="text-right block">{formatCurrency(getValue() as number)}</span>,
      },
      {
        id: 'vatAmount',
        accessorKey: 'vatAmount',
        header: ({ column }) => <SortBtn column={column}>VAT</SortBtn>,
        cell: ({ getValue }) => <span className="text-right block">{formatCurrency(getValue() as number)}</span>,
      },
      {
        id: 'vatExemptSales',
        accessorKey: 'vatExemptSales',
        header: ({ column }) => <SortBtn column={column}>Exempt</SortBtn>,
        cell: ({ getValue }) => <span className="text-right block">{formatCurrency(getValue() as number)}</span>,
      },
      {
        id: 'zeroRatedSales',
        accessorKey: 'zeroRatedSales',
        header: ({ column }) => <SortBtn column={column}>Zero</SortBtn>,
        cell: ({ getValue }) => <span className="text-right block">{formatCurrency(getValue() as number)}</span>,
      },
      {
        id: 'nonVatSales',
        accessorKey: 'nonVatSales',
        header: ({ column }) => <SortBtn column={column}>Non-VAT</SortBtn>,
        cell: ({ getValue }) => <span className="text-right block">{formatCurrency(getValue() as number)}</span>,
      },
      {
        id: 'cost',
        accessorKey: 'cost',
        header: ({ column }) => <SortBtn column={column}>Cost</SortBtn>,
        cell: ({ getValue }) => <span className="text-right block">{formatCurrency(getValue() as number)}</span>,
      },
      {
        id: 'profit',
        accessorKey: 'profit',
        header: ({ column }) => <SortBtn column={column}>Profit</SortBtn>,
        cell: ({ getValue }) => (
          <span className="text-right block font-bold text-green-600">
            {formatCurrency(getValue() as number)}
          </span>
        ),
      },
    ],
    [expandedRows, interval, terminal]
  );

  const table = useReactTable({
    data: filteredSalesData,
    columns,
    state: { sorting, columnVisibility },
    onSortingChange: setSorting,
    onColumnVisibilityChange: setColumnVisibility,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    manualPagination: true,
    pageCount: totalPages,
  });

  return {
    table,
    expandedRows,
    toggleRowExpansion,
  };
}
