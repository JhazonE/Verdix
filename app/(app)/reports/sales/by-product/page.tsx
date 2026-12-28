'use client';

import { useState, useEffect, useMemo, Fragment } from 'react';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { format, startOfMonth, endOfMonth } from 'date-fns';
import { Button } from '@/components/ui/button';
import { CalendarIcon, FileDown, FileSpreadsheet, Package2, TrendingUp, Search, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, ChevronDown, ChevronRight as ChevronRightIcon, Download } from 'lucide-react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Calendar } from '@/components/ui/calendar';
import { cn } from '@/lib/utils';
import { useToast } from '@/hooks/use-toast';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { getApiUrl } from '@/lib/api-config';
import { SalesSourceFilter as SalesSourceToggle } from '@/components/sales-source';
import type { SalesSourceFilter } from '@/lib/sales-source';
import { TAX_TYPES, TAX_TYPE_LABELS } from '@/lib/tax-utils';
import { REPORT_FETCH_TIMEOUT_MS } from '@/lib/fetch-report';
import { exportReportPdf, exportReportExcel } from '@/lib/report-print';
import { ProductTransactionHistory } from '@/components/reports/ProductTransactionHistory';
import {
  fetchProductTransactionDetail,
  detailCells,
  DETAIL_HEADERS,
  type ProductTransactionLine,
} from '@/lib/product-transaction-export';

interface ProductSale {
  product: {
    id: string;
    name: string;
    baseUnitBarcode: string | null;
    barcode: string;
    category: string;
    brand: string;
    unitOfMeasure: string;
    warehouse?: string | null;
  };
  unitsSold: number;
  totalRevenue: number;
  totalDiscount: number;
  totalCost: number;
  totalProfit: number;
  numberOfSales: number;
  avgPricePerUnit: number;
}

// One report, four rankings. Top by Sales, Top by Volume and Profit Margin
// used to be separate pages over this same endpoint with identical columns,
// and none of them actually sorted (Top by Volume came back in revenue order).
// The old routes now redirect here with ?sort=.
type ProductSalesSort = 'revenue' | 'volume' | 'profit' | 'margin';

const SORT_OPTIONS: { value: ProductSalesSort; label: string; title: string; by: string }[] = [
  { value: 'revenue', label: 'Revenue (Top by Sales)', title: 'Top by Sales', by: 'revenue' },
  { value: 'volume', label: 'Units Sold (Top by Volume)', title: 'Top by Volume', by: 'units sold' },
  { value: 'profit', label: 'Profit', title: 'Top by Profit', by: 'profit' },
  { value: 'margin', label: 'Margin %', title: 'Profit Margin', by: 'margin %' },
];

const isSort = (v: string | null): v is ProductSalesSort =>
  v === 'revenue' || v === 'volume' || v === 'profit' || v === 'margin';

// Same formula the Margin % column displays, so the ranking matches what is shown.
const marginOf = (r: ProductSale) => (r.totalRevenue > 0 ? (r.totalProfit / r.totalRevenue) * 100 : 0);

const sortValue = (r: ProductSale, sort: ProductSalesSort) =>
  sort === 'volume' ? r.unitsSold : sort === 'profit' ? r.totalProfit : sort === 'margin' ? marginOf(r) : r.totalRevenue;

function sortProductSales(rows: ProductSale[], sort: ProductSalesSort): ProductSale[] {
  return [...rows].sort((a, b) =>
    sortValue(b, sort) - sortValue(a, sort) ||
    b.totalRevenue - a.totalRevenue ||
    (a.product.name || '').localeCompare(b.product.name || '')
  );
}

export default function SalesByProductPage() {
  const [fromDate, setFromDate] = useState<Date | undefined>(startOfMonth(new Date()));
  const [toDate, setToDate] = useState<Date | undefined>(endOfMonth(new Date()));
  // All / POS / Backoffice, sent as ?source= (lib/sales-source.ts).
  const [sourceFilter, setSourceFilter] = useState<SalesSourceFilter>('all');
  const [records, setRecords] = useState<ProductSale[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [expandedRows, setExpandedRows] = useState<Set<string>>(new Set());
  const [includeDetail, setIncludeDetail] = useState(true);
  const [isExporting, setIsExporting] = useState(false);
  const [pageSize, setPageSize] = useState(10);
  const [totalItems, setTotalItems] = useState(0);
  // BIR tax bucket filter. 'all' means no filter. Because tax_type only exists
  // on POS line items, filtering by it drops sales invoices and sales orders
  // from the totals — the API reports that back in taxTypeScopedToPos and the
  // notice below the filters explains it.
  const [taxType, setTaxType] = useState<string>('all');
  // The bucket the rows on screen were fetched with. Changing the dropdown does
  // nothing until Show Report, so the detail must follow this, not `taxType`.
  const [appliedTaxType, setAppliedTaxType] = useState<string>('all');
  const [taxScopedToPos, setTaxScopedToPos] = useState(false);
  const [sortBy, setSortBy] = useState<ProductSalesSort>('revenue');
  const { toast } = useToast();

  // ?sort= comes from the old Top by Sales / Top by Volume / Profit Margin
  // links. Read once on mount (no useSearchParams, so no Suspense boundary).
  useEffect(() => {
    try {
      const s = new URLSearchParams(window.location.search).get('sort');
      if (isSort(s)) setSortBy(s);
    } catch { /* keep default */ }
  }, []);

  const changeSort = (value: string) => {
    if (!isSort(value)) return;
    setSortBy(value);
    setCurrentPage(1);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('sort', value);
      window.history.replaceState(null, '', url.toString());
    } catch { /* URL sync is a convenience only */ }
  };

  const sortOption = SORT_OPTIONS.find((o) => o.value === sortBy) ?? SORT_OPTIONS[0];

  const toggleRow = (productId: string) => {
    setExpandedRows((prev) => {
      const next = new Set(prev);
      if (next.has(productId)) next.delete(productId);
      else next.add(productId);
      return next;
    });
  };

  const summarize = (rows: ProductSale[]) => {
    return {
      unitsSold: rows.reduce((sum, r) => sum + r.unitsSold, 0),
      revenue: rows.reduce((sum, r) => sum + r.totalRevenue, 0),
      cost: rows.reduce((sum, r) => sum + r.totalCost, 0),
      profit: rows.reduce((sum, r) => sum + r.totalProfit, 0),
      products: rows.length,
      avgPrice: rows.length > 0 ? rows.reduce((sum, r) => sum + r.avgPricePerUnit, 0) / rows.length : 0,
    };
  };
  const totals = summarize(records);

  const fetchReport = async () => {
    setIsLoading(true);
    try {
      const params = new URLSearchParams();
      if (fromDate) {
        params.append('startDate', format(fromDate, 'yyyy-MM-dd'));
      }
      if (toDate) {
        params.append('endDate', format(toDate, 'yyyy-MM-dd'));
      }
      params.append('page', currentPage.toString());
      // Paginated client-side from the full result set below, so fetch the whole
      // range: 'page' is sent for the API's benefit but totalPages is recomputed
      // from the rows actually held, and a 1000-row cap silently truncated both
      // the table and the summary cards on any sizeable date range.
      params.append('limit', '100000');
      if (sourceFilter !== 'all') params.append('source', sourceFilter);
      if (searchTerm) {
        params.append('search', searchTerm);
      }
      if (taxType !== 'all') {
        params.append('taxType', taxType);
      }

      const response = await fetch(getApiUrl(`/sales/by-product?${params.toString()}`), { signal: AbortSignal.timeout(REPORT_FETCH_TIMEOUT_MS) });
      if (!response.ok) throw new Error(`API error ${response.status}`);
      const result = await response.json();
      // A 200 carrying success:false is how this API reports its own errors.
      // Falling through used to leave the page with no rows and no message,
      // which read as "no data for this range" rather than "the report failed".
      if (!result.success) {
        throw new Error(result.details || result.error || 'The report could not be generated.');
      }
      if (result.success) {
        setRecords(result.data || []);
        setTotalItems(result.pagination?.totalItems || result.data?.length || 0);
        setTaxScopedToPos(result.taxTypeScopedToPos === true);
        setAppliedTaxType(result.appliedTaxType || 'all');
      }
    } catch (error) {
      console.error("Error fetching sales by product:", error);
      toast({
        title: "Error",
        description: "Failed to fetch product sales data. Please try again.",
        variant: "destructive"
      });
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchReport();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceFilter]);

  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm]);

  // Ranked over the whole range; the rank stays the product's overall
  // position even when the search box narrows the rows shown.
  const sortedRecords = useMemo(() => sortProductSales(records, sortBy), [records, sortBy]);
  const rankOf = useMemo(() => {
    const m = new Map<string, number>();
    sortedRecords.forEach((r, i) => m.set(r.product.id, i + 1));
    return m;
  }, [sortedRecords]);

  // Client-side filtering and pagination
  const filteredRecords = sortedRecords.filter(record => {
    if (!searchTerm.trim()) return true;
    const search = searchTerm.toLowerCase();
    return (
      record.product.name?.toLowerCase().includes(search) ||
      record.product.baseUnitBarcode?.toLowerCase().includes(search) ||
      record.product.barcode?.toLowerCase().includes(search) ||
      record.product.category?.toLowerCase().includes(search) ||
      record.product.brand?.toLowerCase().includes(search)
    );
  });

  const totalPages = Math.ceil(filteredRecords.length / pageSize);
  const startIndex = (currentPage - 1) * pageSize;
  const endIndex = startIndex + pageSize;
  const paginatedRecords = filteredRecords.slice(startIndex, endIndex);

  const loadDetail = async (): Promise<Map<string, ProductTransactionLine[]> | null> => {
    if (!includeDetail) return null;
    setIsExporting(true);
    try {
      const { byProduct, truncated } = await fetchProductTransactionDetail({
        startDate: fromDate ? format(fromDate, 'yyyy-MM-dd') : undefined,
        endDate: toDate ? format(toDate, 'yyyy-MM-dd') : undefined,
        search: searchTerm || undefined,
        source: sourceFilter,
        taxType: appliedTaxType,
      });
      if (truncated) {
        toast({
          title: 'Detail truncated',
          description:
            'This range has too many transactions to attach in full. Narrow the dates and export again.',
          variant: 'destructive',
        });
      }
      return byProduct;
    } catch {
      toast({
        title: 'Detail unavailable',
        description: 'Exporting without transaction history.',
        variant: 'destructive',
      });
      return null;
    } finally {
      setIsExporting(false);
    }
  };

  const exportToPDF = async () => {
    // The PDF covers the rows the search box leaves, like the Excel export.
    // It used every fetched row, so the two exports disagreed while searching.
    const pdfTotals = summarize(filteredRecords);
    const byProduct = await loadDetail();
    const fileName = `Sales_By_Product_${format(fromDate || new Date(), 'yyyyMMdd')}_${format(toDate || new Date(), 'yyyyMMdd')}.pdf`;
    const ok = exportReportPdf<ProductSale>({
      title: `Sales by Product Report - ${sortOption.title}`,
      dateRange: `From: ${fromDate ? format(fromDate, 'yyyy-MM-dd') : 'N/A'} To: ${toDate ? format(toDate, 'yyyy-MM-dd') : 'N/A'}`,
      summary: [
        { label: 'Total Products', value: String(pdfTotals.products) },
        { label: 'Total Units Sold', value: String(pdfTotals.unitsSold) },
        { label: 'Total Revenue', value: formatCurrency(pdfTotals.revenue) },
        { label: 'Total Profit', value: formatCurrency(pdfTotals.profit) },
        { label: 'Avg Price/Unit', value: formatCurrency(pdfTotals.avgPrice) },
      ],
      columns: [
        { header: 'Rank', width: 12, align: 'right', cell: (r) => String(rankOf.get(r.product.id) ?? '') },
        { header: 'Product', width: 30, cell: (r) => r.product.name || 'N/A' },
        { header: 'Barcode', width: 25, cell: (r) => r.product.baseUnitBarcode || r.product.barcode || '-' },
        { header: 'Category', width: 25, cell: (r) => r.product.category || '-' },
        { header: 'Brand', width: 25, cell: (r) => r.product.brand || '-' },
        { header: 'Warehouse', width: 22, cell: (r) => r.product.warehouse || '-' },
        { header: 'Units Sold', width: 18, align: 'right', cell: (r) => r.unitsSold.toString() },
        { header: 'UOM', width: 15, cell: (r) => r.product.unitOfMeasure || '-' },
        { header: 'Revenue', width: 22, align: 'right', cell: (r) => r.totalRevenue.toFixed(2) },
        { header: 'Cost', width: 20, align: 'right', cell: (r) => r.totalCost.toFixed(2) },
        { header: 'Profit', width: 20, align: 'right', cell: (r) => r.totalProfit.toFixed(2) },
        { header: 'Margin %', width: 18, align: 'right', cell: (r) => (r.totalRevenue > 0 ? ((r.totalProfit / r.totalRevenue) * 100) : 0).toFixed(1) + '%' },
        { header: '# Sales', width: 15, align: 'right', cell: (r) => r.numberOfSales.toString() },
      ],
      rows: filteredRecords,
      totals: ['TOTALS', null, null, null, null, null, pdfTotals.unitsSold.toString(), null, pdfTotals.revenue.toFixed(2), pdfTotals.cost.toFixed(2), pdfTotals.profit.toFixed(2), null, null],
      detail: byProduct ? {
        headers: DETAIL_HEADERS,
        widths: [30, 26, 30, 12, 16, 18, 20, 20, 20],
        rightAlign: [3, 4, 5, 6, 7, 8],
        rows: (r: ProductSale) => (byProduct.get(r.product.id) || []).map(detailCells),
      } : undefined,
      fileName,
    });
    if (!ok) {
      toast({ title: 'No Data', description: 'No records to export. Please fetch the report first.', variant: 'destructive' });
      return;
    }
    toast({ title: 'PDF Exported', description: `Report saved as ${fileName}` });
  };

  const exportToExcel = async () => {
    const byProduct = await loadDetail();
    const unitsSoldSum = filteredRecords.reduce((s, r) => s + Number(r.unitsSold), 0);
    const revenueSum = filteredRecords.reduce((s, r) => s + Number(r.totalRevenue), 0);
    const costSum = filteredRecords.reduce((s, r) => s + Number(r.totalCost), 0);
    const profitSum = filteredRecords.reduce((s, r) => s + Number(r.totalProfit), 0);
    const fileName = `Sales_By_Product_${format(fromDate || new Date(), 'yyyyMMdd')}_${format(toDate || new Date(), 'yyyyMMdd')}.xls`;
    const ok = exportReportExcel<ProductSale>({
      title: `Sales by Product Report - ${sortOption.title}`,
      subtitle: `From: ${fromDate ? format(fromDate, 'yyyy-MM-dd') : 'N/A'} To: ${toDate ? format(toDate, 'yyyy-MM-dd') : 'N/A'}`,
      columns: [
        { header: 'Rank', align: 'right', cell: (r) => rankOf.get(r.product.id) ?? '' },
        { header: 'Product', cell: (r) => r.product.name || 'N/A' },
        { header: 'Barcode', cell: (r) => r.product.baseUnitBarcode || r.product.barcode || '-' },
        { header: 'Category', cell: (r) => r.product.category || '-' },
        { header: 'Brand', cell: (r) => r.product.brand || '-' },
        { header: 'Warehouse', cell: (r) => r.product.warehouse || '-' },
        { header: 'Units Sold', align: 'right', cell: (r) => r.unitsSold },
        { header: 'UOM', cell: (r) => r.product.unitOfMeasure || '-' },
        { header: 'Revenue', align: 'right', cell: (r) => r.totalRevenue },
        { header: 'Cost', align: 'right', cell: (r) => r.totalCost },
        { header: 'Profit', align: 'right', cell: (r) => r.totalProfit },
        { header: 'Margin %', align: 'right', cell: (r) => (r.totalRevenue > 0 ? ((r.totalProfit / r.totalRevenue) * 100) : 0).toFixed(1) + '%' },
        { header: '# Sales', align: 'right', cell: (r) => r.numberOfSales },
      ],
      rows: filteredRecords,
      totals: ['TOTALS', null, null, null, null, null, unitsSoldSum, null, revenueSum.toFixed(2), costSum.toFixed(2), profitSum.toFixed(2), null, null],
      detail: byProduct ? {
        headers: DETAIL_HEADERS,
        rows: (r: ProductSale) => (byProduct.get(r.product.id) || []).map(detailCells),
      } : undefined,
      fileName,
    });
    if (!ok) {
      toast({ title: 'No Data', description: 'No records to export. Please fetch the report first.', variant: 'destructive' });
      return;
    }
    toast({ title: 'Excel Exported', description: `Report saved as ${fileName}` });
  };

  const formatCurrency = (value: number) => {
    return `₱${value.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Package2 className="h-5 w-5 text-green-600" />
                Sales by Product Report
              </CardTitle>
              <CardDescription>
                Product performance ranked by revenue, units sold, profit or margin
              </CardDescription>
            </div>
            <Badge variant="outline" className="text-sm border-green-600 text-green-600">
              {records.length} Product{records.length !== 1 ? 's' : ''}
            </Badge>
          </div>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap items-end gap-4">
            <div className="space-y-2">
              <label className="block text-sm font-medium">From Date</label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    className={cn(
                      "w-[210px] justify-start text-left font-normal",
                      !fromDate && "text-muted-foreground"
                    )}
                  >
                    <CalendarIcon className="mr-2 h-4 w-4" />
                    {fromDate ? format(fromDate, "PPP") : "Select date"}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <Calendar
                    mode="single"
                    selected={fromDate}
                    onSelect={setFromDate}
                    initialFocus
                  />
                </PopoverContent>
              </Popover>
            </div>

            <div className="space-y-2">
              <label className="block text-sm font-medium">To Date</label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    className={cn(
                      "w-[210px] justify-start text-left font-normal",
                      !toDate && "text-muted-foreground"
                    )}
                  >
                    <CalendarIcon className="mr-2 h-4 w-4" />
                    {toDate ? format(toDate, "PPP") : "Select date"}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <Calendar
                    mode="single"
                    selected={toDate}
                    onSelect={setToDate}
                    initialFocus
                  />
                </PopoverContent>
              </Popover>
            </div>

            <div className="space-y-2">
              <label className="block text-sm font-medium">Tax Type</label>
              <Select value={taxType} onValueChange={setTaxType}>
                <SelectTrigger className="w-[180px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Tax Types</SelectItem>
                  {TAX_TYPES.map((t) => (
                    <SelectItem key={t} value={t}>
                      {TAX_TYPE_LABELS[t]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <label className="block text-sm font-medium">Rank by</label>
              <Select value={sortBy} onValueChange={changeSort}>
                <SelectTrigger className="w-[220px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SORT_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <label className="block text-sm font-medium">Source</label>
              <SalesSourceToggle value={sourceFilter} onChange={setSourceFilter} className="h-10" />
            </div>

            <Button
              onClick={fetchReport}
              disabled={isLoading}
            >
              {isLoading ? 'Loading...' : 'Show Report'}
            </Button>

            {/* One Export control: the formats and the setting that governs
                them live together in its menu, rather than a loose checkbox
                sitting between Show Report and the export buttons. */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  disabled={isLoading || isExporting || records.length === 0}
                  variant="outline"
                  className="border-green-600 text-green-600 hover:bg-green-50"
                >
                  <Download className="mr-2 h-4 w-4" />
                  {isExporting ? 'Preparing...' : 'Export'}
                  <ChevronDown className="ml-2 h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64">
                <DropdownMenuItem onClick={exportToPDF}>
                  <FileDown className="mr-2 h-4 w-4 text-green-600" />
                  Export to PDF
                </DropdownMenuItem>
                <DropdownMenuItem onClick={exportToExcel}>
                  <FileSpreadsheet className="mr-2 h-4 w-4 text-emerald-700" />
                  Export to Excel
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {/* Kept open on click: this is a setting for the two items
                    above, not a third thing to pick. */}
                <DropdownMenuCheckboxItem
                  checked={includeDetail}
                  onCheckedChange={(v) => setIncludeDetail(v === true)}
                  onSelect={(e) => e.preventDefault()}
                  className="items-start [&>span:first-child]:top-2"
                >
                  <span className="flex flex-col">
                    <span>Include transaction history</span>
                    <span className="text-xs text-muted-foreground">
                      Each product&apos;s sales, with cost and profit per line
                    </span>
                  </span>
                </DropdownMenuCheckboxItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          {/* Only shown when a tax filter actually narrowed the sources. A tax
              bucket is recorded per POS line item and nowhere else, so these
              totals legitimately exclude invoices and orders — saying so beats
              leaving the user to wonder why the figures dropped. */}
          {taxScopedToPos && (
            <p className="mt-4 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200">
              Showing <strong>POS sales only</strong>. Sales invoices and sales orders
              do not record a tax type, so they are excluded while a tax type is
              selected.
            </p>
          )}
        </CardContent>
      </Card>

      {/* Summary Cards */}
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Total Units Sold</CardTitle>
            <Package2 className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-green-600">{totals.unitsSold.toLocaleString()}</div>
            <p className="text-xs text-muted-foreground">Across all products</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Total Revenue</CardTitle>
            <div className="h-4 w-4 flex items-center justify-center text-muted-foreground font-semibold text-base">₱</div>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-blue-600">{formatCurrency(totals.revenue)}</div>
            <p className="text-xs text-muted-foreground">Total product sales</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Total Products</CardTitle>
            <TrendingUp className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-purple-600">{totals.products}</div>
            <p className="text-xs text-muted-foreground">Products sold</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Total Profit</CardTitle>
            <TrendingUp className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className={cn("text-2xl font-bold", totals.profit >= 0 ? "text-green-600" : "text-red-600")}>
              {formatCurrency(totals.profit)}
            </div>
            <p className="text-xs text-muted-foreground">Revenue minus cost</p>
          </CardContent>
        </Card>
      </div>

      {/* Data Section */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle>{sortOption.title}</CardTitle>
              <CardDescription>
                Products ranked by {sortOption.by}, highest first
              </CardDescription>
            </div>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search products..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pl-9 w-[250px]"
              />
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <Table className="w-full text-sm">
            <TableHeader>
              <TableRow className="bg-muted/50">
                <TableHead className="py-2 px-2 w-[40px]"></TableHead>
                <TableHead className="py-2 px-2 w-[50px] text-right">Rank</TableHead>
                <TableHead className="py-2 px-3">Product Name</TableHead>
                <TableHead className="py-2 px-2">Barcode</TableHead>
                <TableHead className="py-2 px-2">Category</TableHead>
                <TableHead className="py-2 px-2">Brand</TableHead>
                <TableHead className="py-2 px-2">Warehouse</TableHead>
                <TableHead className="py-2 px-2 text-right">Units Sold</TableHead>
                <TableHead className="py-2 px-2">UOM</TableHead>
                <TableHead className="py-2 px-2 text-right">Revenue</TableHead>
                <TableHead className="py-2 px-2 text-right">Cost</TableHead>
                <TableHead className="py-2 px-2 text-right">Profit</TableHead>
                <TableHead className="py-2 px-2 text-right">Margin %</TableHead>
                <TableHead className="py-2 px-2 text-right"># Sales</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {paginatedRecords.length > 0 ? (
                paginatedRecords.map((record) => {
                  const profitMargin = record.totalRevenue > 0 ? ((record.totalProfit / record.totalRevenue) * 100) : 0;
                  return (
                    <Fragment key={record.product.id}>
                    <TableRow
                      className="cursor-pointer hover:bg-muted/50 transition-colors text-xs"
                      onClick={() => toggleRow(record.product.id)}
                    >
                      <TableCell className="py-2 px-2">
                        {expandedRows.has(record.product.id) ? (
                          <ChevronDown className="h-4 w-4 text-primary" />
                        ) : (
                          <ChevronRightIcon className="h-4 w-4 text-muted-foreground" />
                        )}
                      </TableCell>
                      <TableCell className="py-2 px-2 text-right font-mono text-muted-foreground">{rankOf.get(record.product.id)}</TableCell>
                      <TableCell className="py-2 px-3 font-medium">{record.product.name}</TableCell>
                      <TableCell className="py-2 px-2 text-muted-foreground">{record.product.baseUnitBarcode || record.product.barcode || '-'}</TableCell>
                      <TableCell className="py-2 px-2">{record.product.category || '-'}</TableCell>
                      <TableCell className="py-2 px-2">{record.product.brand || '-'}</TableCell>
                      <TableCell className="py-2 px-2 text-muted-foreground">{record.product.warehouse || '-'}</TableCell>
                      <TableCell className="py-2 px-2 text-right font-mono font-semibold">
                        {record.unitsSold}
                      </TableCell>
                      <TableCell className="py-2 px-2">{record.product.unitOfMeasure || '-'}</TableCell>
                      <TableCell className="py-2 px-2 text-right font-mono text-blue-600">
                        {record.totalRevenue.toFixed(2)}
                      </TableCell>
                      <TableCell className="py-2 px-2 text-right font-mono text-muted-foreground">
                        {record.totalCost.toFixed(2)}
                      </TableCell>
                      <TableCell className={cn(
                        "py-2 px-2 text-right font-mono",
                        record.totalProfit >= 0 ? "text-green-600" : "text-red-600"
                      )}>
                        {record.totalProfit.toFixed(2)}
                      </TableCell>
                      <TableCell className={cn(
                        "py-2 px-2 text-right font-mono font-semibold",
                        profitMargin >= 30 ? "text-green-600" : profitMargin >= 15 ? "text-yellow-600" : "text-red-600"
                      )}>
                        {profitMargin.toFixed(1)}%
                      </TableCell>
                      <TableCell className="py-2 px-2 text-right font-mono">
                        {record.numberOfSales}
                      </TableCell>
                    </TableRow>
                    {expandedRows.has(record.product.id) && (
                      <ProductTransactionHistory
                        productId={record.product.id}
                        startDate={fromDate ? format(fromDate, 'yyyy-MM-dd') : undefined}
                        endDate={toDate ? format(toDate, 'yyyy-MM-dd') : undefined}
                        source={sourceFilter}
                        taxType={appliedTaxType}
                        colSpan={14}
                      />
                    )}
                    </Fragment>
                  );
                })
              ) : (
                <TableRow>
                  <TableCell colSpan={14} className="h-24 text-center">
                    {isLoading ? (
                      <div className="flex items-center justify-center gap-2">
                        <div className="h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent"></div>
                        Loading...
                      </div>
                    ) : (
                      <span className="text-muted-foreground">
                        No product sales found for the selected date range.
                      </span>
                    )}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
          
          {/* Pagination Controls */}
          {filteredRecords.length > 0 && (
            <div className="flex items-center justify-between px-6 py-4 border-t">
              <div className="flex items-center gap-2">
                <span className="text-sm text-muted-foreground">
                  Showing {startIndex + 1} to {Math.min(endIndex, filteredRecords.length)} of {filteredRecords.length} entries
                </span>
              </div>
              
              <div className="flex items-center gap-6">
                <div className="flex items-center gap-2">
                  <span className="text-sm text-muted-foreground">Rows per page:</span>
                  <Select
                    value={pageSize.toString()}
                    onValueChange={(value) => {
                      setPageSize(Number(value));
                      setCurrentPage(1);
                    }}
                  >
                    <SelectTrigger className="w-[70px] h-8">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="5">5</SelectItem>
                      <SelectItem value="10">10</SelectItem>
                      <SelectItem value="20">20</SelectItem>
                      <SelectItem value="50">50</SelectItem>
                      <SelectItem value="100">100</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="flex items-center gap-1">
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-8 w-8"
                    onClick={() => setCurrentPage(1)}
                    disabled={currentPage === 1}
                  >
                    <ChevronsLeft className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-8 w-8"
                    onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
                    disabled={currentPage === 1}
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </Button>
                  
                  <div className="flex items-center gap-1 px-2">
                    <span className="text-sm font-medium">
                      Page {currentPage} of {totalPages}
                    </span>
                  </div>

                  <Button
                    variant="outline"
                    size="icon"
                    className="h-8 w-8"
                    onClick={() => setCurrentPage(prev => Math.min(totalPages, prev + 1))}
                    disabled={currentPage === totalPages}
                  >
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-8 w-8"
                    onClick={() => setCurrentPage(totalPages)}
                    disabled={currentPage === totalPages}
                  >
                    <ChevronsRight className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
