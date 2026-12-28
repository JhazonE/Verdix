'use client';

import { useDetailsFilters } from './use-details-filters';
import { useDetailsQuery } from './use-details-query';
import { useDetailsUtils } from './use-details-utils';
import { useDetailsTable } from './use-details-table';

export function useSalesDetails() {
  const filters = useDetailsFilters();
  const { sales, isLoading, totalPages, totalRecords, totals } = useDetailsQuery({
    dateRange: filters.dateRange,
    terminalId: filters.terminalId,
    paymentTypeFilter: filters.paymentTypeFilter,
    searchTerm: filters.searchTerm,
    sourceFilter: filters.sourceFilter,
    currentPage: filters.currentPage,
    limit: filters.limit,
  });
  const { filteredSales, summaryTotals, exportToCSV, exportToPDF } = useDetailsUtils({
    sales,
    dateRange: filters.dateRange,
    terminalId: filters.terminalId,
    paymentTypeFilter: filters.paymentTypeFilter,
    sourceFilter: filters.sourceFilter,
    searchTerm: filters.searchTerm,
    totals,
  });
  const { table } = useDetailsTable({ filteredSales, totalPages, expandedRows: filters.expandedRows });

  return {
    ...filters,
    sales,
    isLoading,
    totalPages,
    totalRecords,
    filteredSales,
    summaryTotals,
    exportToCSV,
    exportToPDF,
    table,
  };
}
