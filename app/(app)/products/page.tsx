'use client';

import Image from 'next/image';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Product } from '@/lib/types';
import { Skeleton } from '@/components/ui/skeleton';
import { AddProductDialog } from './add-product/add-product-dialog';
import { ManageBrandsDialog } from './brands/ManageBrandsDialog';
import { ManageCategoriesDialog } from './categories/ManageCategoriesDialog';
import { ManageDepartmentsDialog } from './departments/ManageDepartmentsDialog';
import { EditProductDialog } from './edit-product/edit-product-dialog';
import { ManagePriceLevelsDialog } from './price-levels/ManagePriceLevelsDialog';
import { ManageSuppliersDialog } from './suppliers/ManageSuppliersDialog';
import { ManageShelfLocationsDialog } from './shelf-locations/ManageShelfLocationsDialog';
import { ManageUnitOfMeasureDialog } from './units-of-measure/ManageUnitOfMeasureDialog';
import { ManageWarehousesDialog } from '../sales/manage-warehouses/ManageWarehousesDialog';

import { Search, Trash2, PlusCircle, Settings, ShoppingCart, MoreVertical, Edit, Eye, Copy, AlertTriangle, Printer, ChevronRight, ChevronDown, Pencil, ClipboardCheck, MoveHorizontal, CalendarClock } from 'lucide-react';
import { SetExpirationDialog } from '../inventory/set-expiration-dialog/SetExpirationDialog';
import { StockAdjustmentDialog } from '../inventory/stock-adjustment-dialog/StockAdjustmentDialog';
import { StockTransferDialog } from '../inventory/stock-transfer-dialog/StockTransferDialog';
import { isService } from '@/lib/product-type';
import { PrintBarcodeDialog } from './print-barcode/print-barcode-dialog';
import { useState, useMemo, useEffect, useRef, useCallback, Suspense } from 'react';
import { useDebounce } from '@/hooks/use-debounce';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { cn, formatQuantity, formatStockQuantity } from '@/lib/utils';
import { resolveDefaultWarehouseId, shouldSeedWarehouseFilter } from '@/lib/default-warehouse';
import { WarehouseScope } from '@/components/warehouse-scope';
import { formatUnitStockText } from '@/components/unit-stock-view';
import { ViewProductDialog } from './view-product/view-product-dialog';
import { getProducts, getProductsCount, deleteProduct, getDepartments, getWarehouseProductCounts } from './actions';
import { useToast } from '@/hooks/use-toast';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog';
import { AddPurchaseOrderDialog } from '../purchases/add-purchase-order/add-purchase-order-dialog';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { useLiveRefresh, dispatchStockUpdate } from '@/hooks/use-live-refresh';

/**
 * Every configured price level with the price this unit actually sells at,
 * for the Price Levels column.
 *
 * Listing only the rows in `product_selling_unit_price_levels` hid the DEFAULT
 * level (usually "Retail") on almost every product, because a product whose
 * shelf price has never been overridden has no row for it — the price lives in
 * the unit's own `price` column. 727 products carried a Whosale row while only
 * 33 carried a Retail one, so the column read as if Retail did not exist.
 *
 * The fallback matches lib/pricing.ts: a level with no override row for a unit
 * resolves to that unit's OWN price, never another unit's and never a computed
 * multiple. A level is listed only when it has a real price to show.
 */
function priceLevelsForUnit(
  unit: { price?: number | null; priceLevels?: { levelId: string; price: number }[] } | undefined,
  allLevels: { id: string; name: string; isDefault?: boolean }[] | undefined,
): { levelId: string; name: string; price: number }[] {
  if (!unit) return [];
  const rows = unit.priceLevels || [];
  const byId = new Map(rows.map((r) => [r.levelId, r.price]));

  // Configured levels first, in their configured order, so the column reads
  // the same way on every row.
  const out: { levelId: string; name: string; price: number }[] = [];
  for (const level of allLevels || []) {
    const override = byId.get(level.id);
    const price = override ?? (level.isDefault ? unit.price ?? undefined : undefined);
    if (typeof price === 'number') out.push({ levelId: level.id, name: level.name, price });
  }

  // Any row whose level is no longer configured still shows, labelled by id,
  // rather than vanishing — a price someone set should not disappear silently.
  for (const row of rows) {
    if (!(allLevels || []).some((l) => l.id === row.levelId)) {
      out.push({ levelId: row.levelId, name: row.levelId, price: row.price });
    }
  }
  return out;
}

function ProductRow({ product, onProductDeleted, onProductUpdated, products, productOptions, onOptionsRefresh, lowStockThreshold, requireAdjustmentConfirmation, requireTransferConfirmation }: {
  product: Product;
  onProductDeleted?: () => void;
  onProductUpdated?: () => void;
  products: Product[];
  productOptions?: any;
  onOptionsRefresh?: () => void;
  lowStockThreshold?: number;
  requireAdjustmentConfirmation?: boolean;
  requireTransferConfirmation?: boolean;
}) {
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [viewDialogOpen, setViewDialogOpen] = useState(false);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [restockDialogOpen, setRestockDialogOpen] = useState(false);
  const [printBarcodeOpen, setPrintBarcodeOpen] = useState(false);
  const [unitsExpanded, setUnitsExpanded] = useState(false);
  // Stock actions, mirroring the Inventory page's row menu so a product can be
  // adjusted/counted/transferred without leaving Products.
  const [isAdjustOpen, setIsAdjustOpen] = useState(false);
  const [isCountOpen, setIsCountOpen] = useState(false);
  const [isTransferOpen, setIsTransferOpen] = useState(false);
  const [isExpirationOpen, setIsExpirationOpen] = useState(false);

  const extraSellingUnits = (product.sellingUnits || []).filter((u) => !u.isBase);
  const baseUnit = product.sellingUnits?.find((u) => u.isBase);
  // Falls back to the product's own price when the row predates selling units,
  // so the default level still shows rather than the cell reading as empty.
  const baseUnitDisplayLevels = priceLevelsForUnit(
    baseUnit ?? { price: product.price, priceLevels: [] },
    productOptions?.priceLevels,
  );

  const { toast } = useToast();
  // Services carry no stock, so the stock ladder does not apply — flagging one
  // "Out of Stock" reads as a problem to fix when it is simply how they work.
  const isServiceProduct = product.type === 'service';

  // Effective threshold matches the Low Stock filter/report/notification bell:
  // a product is low stock once it drops under its own reorder point OR the
  // store-wide Low Stock Threshold, whichever is higher.
  const effectiveReorderPoint = Math.max(product.reorderPoint, lowStockThreshold || 0);
  const stockStatus =
    isServiceProduct
      ? 'service'
      : product.stock <= 0
      ? 'out-of-stock'
      : product.stock < effectiveReorderPoint
        ? 'low-stock'
        : 'in-stock';

  const handleDeleteConfirm = async () => {
    const result = await deleteProduct(product.id);
    if (result.success) {
      toast({
        title: 'Product deleted',
        description: result.message,
      });
      if (onProductDeleted) onProductDeleted();
      setDeleteDialogOpen(false);
    } else {
      toast({
        variant: 'destructive',
        title: 'Error deleting product',
        description: result.message,
      });
    }
  };

  return (
    <>
      <TableRow>
        <TableCell className="hidden sm:table-cell">
          {extraSellingUnits.length > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-6 w-6"
              onClick={() => setUnitsExpanded((v) => !v)}
              aria-label={unitsExpanded ? 'Collapse selling units' : 'Expand selling units'}
            >
              {unitsExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
            </Button>
          ) : (
            <div className="w-10"></div>
          )}
        </TableCell>
        <TableCell className="font-medium">
          {product.name}
          {product.expirationDate && (
            <div className="text-[10px] text-orange-600 font-medium flex items-center gap-1 mt-0.5">
              <span className="w-1.5 h-1.5 rounded-full bg-orange-600" />
              Exp: {new Date(product.expirationDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
            </div>
          )}
        </TableCell>
        <TableCell className="hidden md:table-cell">
          {product.sellingUnits?.find((su) => su.isBase)?.barcode || product.barcode}
        </TableCell>
        <TableCell className="hidden sm:table-cell text-center text-muted-foreground">
          {product.unitOfMeasure}
        </TableCell>
        <TableCell className="text-center">
          <span className="inline-flex items-center justify-center gap-1.5">
            {stockStatus === 'out-of-stock' && (
              <span className="h-2 w-2 rounded-full bg-red-500" title="Out of Stock" />
            )}
            {stockStatus === 'low-stock' && (
              <span className="h-2 w-2 rounded-full bg-amber-500" title="Low Stock" />
            )}
            <span className="font-bold">{formatStockQuantity(product.stock)}</span>
          </span>
        </TableCell>
        <TableCell className="hidden md:table-cell text-right">
          {/* A package's products.cost is NULL by design; its cost is the sum of its
              components' current costs (packageCost, stamped by applyPackageData). */}
          {product.type === 'package' && typeof product.packageCost === 'number' ? (
            <span title="Estimated from current component costs">₱{product.packageCost.toFixed(2)}</span>
          ) : product.cost && typeof product.cost === 'number' ? `₱${product.cost.toFixed(2)}` : '—'}
        </TableCell>
        <TableCell className="hidden md:table-cell text-right">
          {baseUnitDisplayLevels.length > 0 ? (
            <div className="flex flex-wrap justify-end gap-x-2 gap-y-0.5">
              {baseUnitDisplayLevels.map((pl) => (
                <span key={pl.levelId} className="text-xs whitespace-nowrap">
                  <span className="text-muted-foreground">{pl.name}:</span> ₱{pl.price.toFixed(2)}
                </span>
              ))}
            </div>
          ) : (
            typeof product.price === 'number' ? `₱${product.price.toFixed(2)}` : 'N/A'
          )}
        </TableCell>
        <TableCell className="hidden md:table-cell text-center">
          {product.warehouseName || '—'}
        </TableCell>
        <TableCell className="hidden md:table-cell text-center">
          {product.shelfLocationNames || product.shelfLocationName || '—'}
        </TableCell>
        <TableCell className="text-right">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" className="h-8 w-8 p-0">
                <span className="sr-only">Open menu</span>
                <MoreVertical className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>Actions</DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setViewDialogOpen(true)}>
                <Eye className="mr-2 h-4 w-4" />
                <span>View Details</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setEditDialogOpen(true)}>
                <Edit className="mr-2 h-4 w-4" />
                <span>Edit Product</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setPrintBarcodeOpen(true)}>
                <Printer className="mr-2 h-4 w-4" />
                <span>Print Barcode</span>
              </DropdownMenuItem>

              {/* Stock actions — same set as the Inventory row menu. Hidden for
                  services, which carry no stock (the API rejects these too). */}
              {!isService(product) && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => setIsAdjustOpen(true)}>
                    <Pencil className="mr-2 h-4 w-4 text-muted-foreground" />
                    <span>Adjust Stock</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setIsCountOpen(true)}>
                    <ClipboardCheck className="mr-2 h-4 w-4 text-muted-foreground" />
                    <span>Physical Count</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setIsTransferOpen(true)}>
                    <MoveHorizontal className="mr-2 h-4 w-4 text-muted-foreground" />
                    <span>Transfer Stock</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setIsExpirationOpen(true)}>
                    <CalendarClock className="mr-2 h-4 w-4 text-muted-foreground" />
                    <span>Set Expiration</span>
                  </DropdownMenuItem>
                </>
              )}

              {/* Restock Option */}
              {stockStatus !== 'in-stock' && (
                  <DropdownMenuItem onClick={() => setRestockDialogOpen(true)} className="text-orange-600 focus:text-orange-600">
                    <ShoppingCart className="mr-2 h-4 w-4" />
                    <span>Restock</span>
                  </DropdownMenuItem>
              )}

              <DropdownMenuSeparator />
              <DropdownMenuItem 
                className="text-red-600 focus:text-red-600"
                onSelect={() => setDeleteDialogOpen(true)}
              >
                <Trash2 className="mr-2 h-4 w-4" />
                <span>Delete Product</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Action Dialogs - Nested here to avoid invalid tbody structure */}
          <div className="hidden">
            <PrintBarcodeDialog
              open={printBarcodeOpen}
              onOpenChange={setPrintBarcodeOpen}
              product={product}
            />
            <ViewProductDialog
                open={viewDialogOpen}
                onOpenChange={setViewDialogOpen}
                product={product}
                onProductUpdated={onProductUpdated}
                products={products}
                productOptions={productOptions}
                onOptionsRefresh={onOptionsRefresh}
            />
            <EditProductDialog 
                open={editDialogOpen}
                onOpenChange={setEditDialogOpen}
                product={product} 
                onProductUpdated={onProductUpdated} 
                productOptions={productOptions}
                onOptionsRefresh={onOptionsRefresh}
            />
            <AddPurchaseOrderDialog 
                open={restockDialogOpen}
                onOpenChange={setRestockDialogOpen}
                prefillProduct={product}
                onAddOrder={() => {
                  if (onProductUpdated) onProductUpdated();
                }}
            />
            {!isService(product) && (
              <>
                <StockAdjustmentDialog
                  product={product}
                  onSuccess={onProductUpdated}
                  requireConfirmation={requireAdjustmentConfirmation}
                  open={isAdjustOpen}
                  onOpenChange={setIsAdjustOpen}
                />
                <StockAdjustmentDialog
                  product={product}
                  defaultReason="Physical Count"
                  onSuccess={onProductUpdated}
                  requireConfirmation={requireAdjustmentConfirmation}
                  open={isCountOpen}
                  onOpenChange={setIsCountOpen}
                />
                <StockTransferDialog
                  product={product}
                  onSuccess={onProductUpdated}
                  requireConfirmation={requireTransferConfirmation}
                  open={isTransferOpen}
                  onOpenChange={setIsTransferOpen}
                />
                {/* No requireConfirmation: a date edit moves no stock. */}
                <SetExpirationDialog
                  product={product}
                  onSuccess={onProductUpdated}
                  open={isExpirationOpen}
                  onOpenChange={setIsExpirationOpen}
                />
              </>
            )}
          </div>
        </TableCell>
      </TableRow>

      {unitsExpanded && extraSellingUnits.map((unit, idx) => (
        <TableRow
          key={unit.id || idx}
          className="bg-muted/30 hover:bg-muted/50 text-[13px] [&>td]:py-2"
        >
          <TableCell className="hidden sm:table-cell p-0">
            <div className="ml-4 h-full min-h-8 w-0.5 rounded bg-primary/40" />
          </TableCell>
          <TableCell>
            <div className="flex items-center gap-2 pl-2">
              <span className="text-muted-foreground">↳</span>
              <span className="font-medium">{unit.name}</span>
              {typeof unit.factor === 'number' && (
                <Badge variant="secondary" className="px-1.5 py-0 text-[10px] font-normal">
                  1 = {unit.factor} {product.unitOfMeasure || 'pcs'}
                </Badge>
              )}
            </div>
          </TableCell>
          <TableCell className="hidden md:table-cell">
            {unit.barcode || <span className="text-muted-foreground">—</span>}
          </TableCell>
          <TableCell className="hidden sm:table-cell text-center text-muted-foreground">
            {unit.name}
          </TableCell>
          <TableCell className="text-center">
            <span className="font-semibold">{formatUnitStockText(product.stock, unit.factor, unit.name)}</span>
          </TableCell>
          <TableCell className="hidden md:table-cell text-right">
            {typeof unit.cost === 'number' ? `₱${unit.cost.toFixed(2)}` : '—'}
          </TableCell>
          <TableCell className="hidden md:table-cell text-right">
            {priceLevelsForUnit(unit, productOptions?.priceLevels).length > 0 ? (
              <div className="flex flex-wrap justify-end gap-x-2 gap-y-0.5">
                {priceLevelsForUnit(unit, productOptions?.priceLevels).map((pl) => (
                  <span key={pl.levelId} className="text-xs whitespace-nowrap">
                    <span className="text-muted-foreground">{pl.name}:</span> ₱{pl.price.toFixed(2)}
                  </span>
                ))}
              </div>
            ) : typeof unit.price === 'number' ? (
              `₱${unit.price.toFixed(2)}`
            ) : (
              <span className="text-muted-foreground">—</span>
            )}
          </TableCell>
          <TableCell className="hidden md:table-cell" />
          <TableCell className="hidden md:table-cell" />
          <TableCell />
        </TableRow>
      ))}

      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Are you sure?</AlertDialogTitle>
            <AlertDialogDescription>
              This action cannot be undone. This will permanently delete the product "{product.name}" and all related data.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleDeleteConfirm}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

const HEAD_CLASS = "bg-muted/70 text-foreground font-semibold uppercase tracking-wide text-[11px]";

function ProductSkeleton() {
  return (
    <TableRow>
      <TableCell className="hidden sm:table-cell w-12"><Skeleton className="h-5 w-5" /></TableCell>
      <TableCell><Skeleton className="h-5 w-32" /></TableCell>
      <TableCell className="hidden md:table-cell"><Skeleton className="h-5 w-24" /></TableCell>
      <TableCell className="hidden sm:table-cell"><Skeleton className="h-5 w-10 mx-auto" /></TableCell>
      <TableCell><Skeleton className="h-5 w-12 mx-auto mb-1" /><Skeleton className="h-4 w-16 mx-auto rounded-full" /></TableCell>
      <TableCell className="hidden md:table-cell text-right"><Skeleton className="h-5 w-20 ml-auto" /></TableCell>
      <TableCell className="hidden md:table-cell text-right"><Skeleton className="h-5 w-20 ml-auto" /></TableCell>
      <TableCell className="hidden md:table-cell"><Skeleton className="h-5 w-20 mx-auto" /></TableCell>
      <TableCell className="hidden md:table-cell"><Skeleton className="h-5 w-20 mx-auto" /></TableCell>
      <TableCell className="text-right"><div className='flex gap-2 justify-end'><Skeleton className="h-8 w-8 rounded-full" /></div></TableCell>
    </TableRow>
  );
}

export default function ProductsPage() {
  return (
    <Suspense fallback={<Card><CardHeader><CardTitle>Loading...</CardTitle></CardHeader></Card>}>
        <ProductsContent />
    </Suspense>
  )
}

function ProductsContent() {
  const [searchTerm, setSearchTerm] = useState('');
  const debouncedSearchTerm = useDebounce(searchTerm, 500);
  const searchParams = useSearchParams();
  const filter = searchParams.get('filter');
  
  // Filter States (Active)
  const [selectedBrand, setSelectedBrand] = useState<string>('all');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedSupplier, setSelectedSupplier] = useState<string>('all');
  const [selectedWarehouse, setSelectedWarehouse] = useState<string>('all');
  const [selectedShelfLocation, setSelectedShelfLocation] = useState<string>('all');
  const [selectedStatus, setSelectedStatus] = useState<string>(filter === 'low-stock' ? 'low-stock' : 'all');
  const [selectedDepartment, setSelectedDepartment] = useState<string>('all');
  const [selectedAvailability, setSelectedAvailability] = useState<string>('all');

  // Pending Filters (Inside Dialog)
  const [tempBrand, setTempBrand] = useState('all');
  const [tempCategory, setTempCategory] = useState('all');
  const [tempSupplier, setTempSupplier] = useState('all');
  const [tempShelfLocation, setTempShelfLocation] = useState('all');
  const [tempStatus, setTempStatus] = useState(filter === 'low-stock' ? 'low-stock' : 'all');
  const [tempDepartment, setTempDepartment] = useState('all');
  const [tempAvailability, setTempAvailability] = useState('all');

  const [isFilterDialogOpen, setIsFilterDialogOpen] = useState(false);
  
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const [isBrandsOpen, setIsBrandsOpen] = useState(false);
  const [isCategoriesOpen, setIsCategoriesOpen] = useState(false);
  const [isPriceLevelsOpen, setIsPriceLevelsOpen] = useState(false);
  const [isSuppliersOpen, setIsSuppliersOpen] = useState(false);
  const [isShelfLocationsOpen, setIsShelfLocationsOpen] = useState(false);
  const [isDepartmentsOpen, setIsDepartmentsOpen] = useState(false);
  const [isUnitOfMeasureOpen, setIsUnitOfMeasureOpen] = useState(false);
  const [isWarehousesOpen, setIsWarehousesOpen] = useState(false);

  const filters = {
    search: debouncedSearchTerm || undefined,
    brand: selectedBrand !== 'all' ? selectedBrand : undefined,
    category: selectedCategory !== 'all' ? selectedCategory : undefined,
    supplier: selectedSupplier !== 'all' ? selectedSupplier : undefined,
    warehouse: selectedWarehouse !== 'all' ? selectedWarehouse : undefined,
    shelfLocation: selectedShelfLocation !== 'all' ? selectedShelfLocation : undefined,
    status: selectedStatus !== 'all' ? selectedStatus : undefined,
    department: selectedDepartment !== 'all' ? selectedDepartment : undefined,
    availability: selectedAvailability !== 'all' ? selectedAvailability : undefined,
  };

  const { data: productsDataResult, isLoading: isLoadingProducts, refetch } = useQuery({
    queryKey: ['products', currentPage, pageSize, filters],
    queryFn: async () => {
      const [productsData, totalCount] = await Promise.all([
        getProducts(pageSize, (currentPage - 1) * pageSize, filters),
        getProductsCount(filters)
      ]);
      return { productsData, totalCount };
    },
    // This page builds its own queries rather than going through the
    // use-api.ts hooks, so it never inherited their polling. On a shared
    // database that meant a product edited on one terminal could sit stale
    // on another indefinitely, since no cross-machine invalidation exists.
    refetchInterval: 60 * 1000,
  });

  const allProducts = productsDataResult?.productsData || [];
  const totalProducts = productsDataResult?.totalCount || 0;

  const { data: productOptions, isLoading: isLoadingOptions, refetch: refetchOptions } = useQuery({
    queryKey: ['productOptions'],
    queryFn: async () => {
      const { getProductOptions } = await import('./actions');
      return getProductOptions();
    },
    // Lookup tables (brands, categories, suppliers, warehouses…) change
    // rarely but are what the Add/Edit forms are built out of, so a stale
    // copy is felt as a missing dropdown entry rather than a stale number.
    // Polled slowly because this fans out to eleven queries; the forms also
    // force a refetch of their own when they open.
    staleTime: 60 * 1000,
    refetchInterval: 5 * 60 * 1000,
  });

  const { data: posSettings } = useQuery({
    queryKey: ['posSettings'],
    queryFn: async () => {
      const response = await fetch('/api/pos-settings');
      if (!response.ok) throw new Error('Failed to fetch POS settings');
      return response.json();
    }
  });
  const lowStockThreshold = posSettings?.data?.lowStockThreshold;

  // Per-warehouse row counts for the scope control. Fetched rather than
  // derived: this page is server-paged, so it only ever holds one page of
  // products and cannot count the rest. One cheap GROUP BY, refreshed on the
  // same cadence as the table.
  const { data: warehouseCounts, refetch: refetchWarehouseCounts } = useQuery({
    queryKey: ['warehouseProductCounts'],
    queryFn: () => getWarehouseProductCounts(),
    refetchInterval: 60 * 1000,
  });

  // Open the table on the main warehouse rather than on all of them. A
  // `products` row is warehouse-specific, so an unfiltered table lists the same
  // item once per location, which reads as duplicate rows — see
  // lib/default-warehouse.ts. The warehouse list arrives with productOptions,
  // after first render, so this cannot be the useState initial value.
  //
  // Seeded exactly ONCE. Choosing "All Warehouses" (or Reset) is deliberate,
  // and productOptions refetches on a 5-minute interval — without the guard
  // each refetch would snap the filter back to the default mid-browse.
  const hasSeededWarehouseFilter = useRef(false);
  useEffect(() => {
    const warehouses = productOptions?.warehouses;
    if (!shouldSeedWarehouseFilter(hasSeededWarehouseFilter.current, warehouses)) return;
    hasSeededWarehouseFilter.current = true;
    const defaultWarehouseId = resolveDefaultWarehouseId(warehouses);
    // Nothing resolvable (none configured, or all retired) leaves the filter on
    // 'all': filtering to an id that does not exist would empty the table.
    if (defaultWarehouseId) setSelectedWarehouse(defaultWarehouseId);
  }, [productOptions?.warehouses]);

  // The scope badges live in their own query, so a table refetch alone left
  // them showing a pre-edit number until their 60s interval came round —
  // adding or deleting a product moved the rows but not the count beside the
  // warehouse it moved in. Anything that changes the row set refreshes both.
  const loadProducts = useCallback((page?: number, size?: number) => {
    refetch();
    refetchWarehouseCounts();
  }, [refetch, refetchWarehouseCounts]);

  const loadProductOptions = useCallback(() => {
    refetchOptions();
  }, [refetchOptions]);

  useLiveRefresh(refetch);

  // Reset to page 1 when structural filters or search term change
  useEffect(() => {
    setCurrentPage(1);
  }, [selectedBrand, selectedCategory, selectedSupplier, selectedWarehouse, selectedShelfLocation, selectedStatus, selectedDepartment, selectedAvailability, debouncedSearchTerm]);

  // Server-side results are already filtered
  const products = useMemo(() => {
    return allProducts;
  }, [allProducts]);

  const productTree = useMemo(() => {
    // Children live in the child-units dialog now, so the table is always a
    // flat list. In the unfiltered view getProducts returns top-level products
    // only; under a filter it returns matches at any depth, which is where the
    // "↳ parent" badge earns its place.
    return products ?? [];
  }, [products]);

  const filteredProducts = useMemo(() => {
    return productTree;
  }, [productTree]);

  // The refinements the Filter dialog owns. The WAREHOUSE is deliberately NOT
  // among them: it is a scope on its own control, so counting it here would
  // make the badge claim a refinement the dialog cannot clear, and Reset would
  // silently move the user to another warehouse.
  const activeRefinements = [
    selectedBrand,
    selectedCategory,
    selectedSupplier,
    selectedShelfLocation,
    selectedStatus,
    selectedDepartment,
    selectedAvailability,
  ].filter((v) => v !== 'all');

  return (
    <div className="flex flex-col h-full gap-6 pt-2 overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-2xl border border-border/50 bg-gradient-to-r from-muted/40 via-background to-muted/40 shadow-sm flex-shrink-0">
            <div className="relative group">
              <Search className="absolute left-3 top-[0.65rem] h-4 w-4 text-muted-foreground group-focus-within:text-primary transition-colors" />
              <Input
                type="search"
                placeholder="Search products..."
                className="pl-9 w-full sm:w-[320px] bg-background/70 border-input/50 focus:bg-background transition-all shadow-sm"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" className="bg-background/50 backdrop-blur-sm">
                  <Settings className="mr-2 h-4 w-4" />
                  Manage
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56 glass-card">
                <DropdownMenuLabel>Product Settings</DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => setTimeout(() => setIsBrandsOpen(true), 0)}>
                  Manage Brands
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setTimeout(() => setIsCategoriesOpen(true), 0)}>
                  Manage Categories
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setTimeout(() => setIsPriceLevelsOpen(true), 0)}>
                  Manage Price Levels
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setTimeout(() => setIsSuppliersOpen(true), 0)}>
                  Manage Suppliers
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setTimeout(() => setIsShelfLocationsOpen(true), 0)}>
                  Manage Shelf Locations
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setTimeout(() => setIsDepartmentsOpen(true), 0)}>
                  Manage Departments
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setTimeout(() => setIsWarehousesOpen(true), 0)}>
                  Manage Warehouse
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setTimeout(() => setIsUnitOfMeasureOpen(true), 0)}>
                  Manage Unit of Measure
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            
            <ManageBrandsDialog 
                open={isBrandsOpen}
                onOpenChange={setIsBrandsOpen}
                onBrandAdded={() => loadProducts(currentPage, pageSize)}
                trigger={<span className="sr-only">Open Brands</span>}
            />
            <ManageCategoriesDialog 
                open={isCategoriesOpen}
                onOpenChange={setIsCategoriesOpen}
                onCategoryAdded={() => loadProducts(currentPage, pageSize)}
                trigger={<span className="sr-only">Open Categories</span>}
            />

             <ManagePriceLevelsDialog
                open={isPriceLevelsOpen}
                onOpenChange={setIsPriceLevelsOpen}
                onLevelAdded={() => { loadProductOptions(); loadProducts(currentPage, pageSize); }}
                trigger={<span className="sr-only">Open Price Levels</span>}
            />
             <ManageSuppliersDialog 
                open={isSuppliersOpen}
                onOpenChange={setIsSuppliersOpen}
                onSupplierAdded={() => loadProducts(currentPage, pageSize)}
                trigger={<span className="sr-only">Open Suppliers</span>}
            />
            <ManageShelfLocationsDialog 
                open={isShelfLocationsOpen}
                onOpenChange={setIsShelfLocationsOpen}
                onLocationAdded={() => loadProducts(currentPage, pageSize)}
                trigger={<span className="sr-only">Open Shelf Locations</span>}
            />
            <ManageDepartmentsDialog 
                open={isDepartmentsOpen}
                onOpenChange={setIsDepartmentsOpen}
                onDepartmentAdded={() => {
                    loadProductOptions();
                    loadProducts(currentPage, pageSize);
                }}
                trigger={<span className="sr-only">Open Departments</span>}
            />
            <ManageUnitOfMeasureDialog 
                open={isUnitOfMeasureOpen}
                onOpenChange={setIsUnitOfMeasureOpen}
                onUnitAdded={() => {
                    loadProductOptions();
                    loadProducts(currentPage, pageSize);
                }}
                trigger={<span className="sr-only">Open Units</span>}
            />
            <ManageWarehousesDialog 
                open={isWarehousesOpen}
                onOpenChange={setIsWarehousesOpen}
                onChange={() => {
                    loadProductOptions();
                    loadProducts(currentPage, pageSize);
                }}
                trigger={<span className="sr-only">Open Warehouses</span>}
            />
            <Dialog open={isFilterDialogOpen} onOpenChange={setIsFilterDialogOpen}>
              <DialogTrigger asChild>
                <Button variant="outline" className="gap-2" onClick={() => {
                   // Sync temp with actual when opening
                   setTempBrand(selectedBrand);
                   setTempCategory(selectedCategory);
                   setTempSupplier(selectedSupplier);
                   setTempShelfLocation(selectedShelfLocation);
                   setTempStatus(selectedStatus);
                   setTempDepartment(selectedDepartment);
                   setTempAvailability(selectedAvailability);
                }}>
                   <span className="sr-only">Open filters</span>
                   <Settings className="h-4 w-4 mr-2" />
                   Filter Products
                   {activeRefinements.length > 0 && (
                       <Badge variant="secondary" className="ml-1 h-5 w-5 rounded-full p-0 flex items-center justify-center">
                           {activeRefinements.length}
                       </Badge>
                   )}
                </Button>
              </DialogTrigger>
              <DialogContent className="sm:max-w-[425px]">
                <DialogHeader>
                  <DialogTitle>Filter Products</DialogTitle>
                  <DialogDescription>
                    Narrow down your product list using the filters below.
                  </DialogDescription>
                </DialogHeader>
                <div className="grid gap-4 py-4">
                  <div className="grid gap-2">
                    <Label htmlFor="brand-filter">Brand</Label>
                    <Select value={tempBrand} onValueChange={setTempBrand}>
                      <SelectTrigger id="brand-filter">
                        <SelectValue placeholder="All Brands" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All Brands</SelectItem>
                        {productOptions?.brands?.map((brand: any) => (
                          <SelectItem key={brand.id} value={brand.name}>
                            {brand.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="grid gap-2">
                    <Label htmlFor="category-filter">Category</Label>
                    <Select value={tempCategory} onValueChange={setTempCategory}>
                      <SelectTrigger id="category-filter">
                        <SelectValue placeholder="All Categories" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All Categories</SelectItem>
                        {productOptions?.categories?.map((category: any) => (
                          <SelectItem key={category.id} value={category.name}>
                            {category.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="grid gap-2">
                    <Label htmlFor="supplier-filter">Supplier</Label>
                    <Select value={tempSupplier} onValueChange={setTempSupplier}>
                      <SelectTrigger id="supplier-filter">
                        <SelectValue placeholder="All Suppliers" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All Suppliers</SelectItem>
                        {productOptions?.suppliers?.map((supplier: any) => (
                          <SelectItem key={supplier.id} value={supplier.id}>
                            {supplier.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  {/* Warehouse is NOT offered here: it lives on the scope
                      control above the toolbar. Two controls for one value
                      can disagree, and the dialog is where it used to be
                      hidden — which is the thing this design undoes. */}

                  <div className="grid gap-2">
                    <Label htmlFor="shelf-filter">Shelf Location</Label>
                    <Select value={tempShelfLocation} onValueChange={setTempShelfLocation}>
                      <SelectTrigger id="shelf-filter">
                        <SelectValue placeholder="All Shelves" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All Shelves</SelectItem>
                        {productOptions?.shelfLocations?.map((shelf: any) => (
                          <SelectItem key={shelf.id} value={shelf.id}>
                            {shelf.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="grid gap-2">
                    <Label htmlFor="status-filter">Status</Label>
                    <Select value={tempStatus} onValueChange={setTempStatus}>
                      <SelectTrigger id="status-filter">
                        <SelectValue placeholder="All Statuses" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All Statuses</SelectItem>
                        <SelectItem value="in-stock">In Stock</SelectItem>
                        <SelectItem value="low-stock">Low Stock</SelectItem>
                        <SelectItem value="out-of-stock">Out of Stock</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="availability-filter">Availability</Label>
                    <Select value={tempAvailability} onValueChange={setTempAvailability}>
                      <SelectTrigger id="availability-filter">
                        <SelectValue placeholder="All" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All</SelectItem>
                        <SelectItem value="available">Available</SelectItem>
                        <SelectItem value="unavailable">Unavailable</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="department-filter">Department</Label>
                    <Select value={tempDepartment} onValueChange={setTempDepartment}>
                      <SelectTrigger id="department-filter">
                        <SelectValue placeholder="All Departments" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All Departments</SelectItem>
                        {productOptions?.departments?.map((dept: any) => (
                          <SelectItem key={dept.id} value={dept.name}>
                            {dept.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <DialogFooter className="flex justify-between sm:justify-between">
                   <Button variant="ghost" onClick={() => {
                       setTempBrand('all');
                       setTempCategory('all');
                       setTempSupplier('all');
                       setTempShelfLocation('all');
                       setTempStatus('all');
                       setTempDepartment('all');
                       setTempAvailability('all');
                   }}>Reset</Button>
                   <Button onClick={() => {
                       // Warehouse is not applied from here — Reset above would
                       // otherwise move the user to another warehouse, which is
                       // not what resetting a set of filters should mean.
                       setSelectedBrand(tempBrand);
                       setSelectedCategory(tempCategory);
                       setSelectedSupplier(tempSupplier);
                       setSelectedShelfLocation(tempShelfLocation);
                       setSelectedStatus(tempStatus);
                       setSelectedDepartment(tempDepartment);
                       setSelectedAvailability(tempAvailability);
                       setIsFilterDialogOpen(false);
                   }}>Apply Filters</Button>
                </DialogFooter>
              </DialogContent>
           </Dialog>
            <AddProductDialog
              onProductAdded={() => loadProducts(currentPage, pageSize)}
              productOptions={productOptions}
              onOptionsRefresh={loadProductOptions}
            />
      </div>

      {/* Below the toolbar: search comes first because it is what people reach
          for, and the scope reads as a band over the table it qualifies. Still
          in the open rather than inside Refine — the warehouse decides what the
          Stock column MEANS, so it is not one of the filters. */}
      <WarehouseScope
        warehouses={productOptions?.warehouses ?? []}
        value={selectedWarehouse}
        onChange={(value) => {
          // A direct pick here is the user's own choice, so the one-shot
          // default must not be seeded over it afterwards.
          hasSeededWarehouseFilter.current = true;
          setSelectedWarehouse(value);
        }}
        counts={warehouseCounts?.byWarehouse}
        total={warehouseCounts?.total}
        className="flex-shrink-0"
      />

      <div className="flex flex-wrap items-center gap-3 flex-shrink-0">

        
        {/* Active Filters Badges — warehouse is absent on purpose: the scope
            control shows it, and a chip with an × would offer a second, weaker
            way to change it. */}
        {activeRefinements.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
                 {selectedBrand !== 'all' && (
                     <Badge variant="secondary" className="gap-1 pl-2">
                         Brand: {selectedBrand}
                         <Button variant="ghost" size="icon" className="h-4 w-4 ml-1 hover:bg-transparent" onClick={() => setSelectedBrand('all')}>
                             <span className="sr-only">Remove</span>
                             <span className="text-xs">×</span>
                         </Button>
                     </Badge>
                 )}
                 {selectedCategory !== 'all' && (
                     <Badge variant="secondary" className="gap-1 pl-2">
                         Category: {selectedCategory}
                         <Button variant="ghost" size="icon" className="h-4 w-4 ml-1 hover:bg-transparent" onClick={() => setSelectedCategory('all')}>
                             <span className="sr-only">Remove</span>
                             <span className="text-xs">×</span>
                         </Button>
                     </Badge>
                 )}
                 {selectedSupplier !== 'all' && (
                     <Badge variant="secondary" className="gap-1 pl-2">
                         Supplier: {productOptions?.suppliers?.find((s:any) => s.id === selectedSupplier)?.name || 'Unknown'}
                         <Button variant="ghost" size="icon" className="h-4 w-4 ml-1 hover:bg-transparent" onClick={() => setSelectedSupplier('all')}>
                             <span className="sr-only">Remove</span>
                             <span className="text-xs">×</span>
                         </Button>
                     </Badge>
                 )}
                 {selectedShelfLocation !== 'all' && (
                     <Badge variant="secondary" className="gap-1 pl-2">
                         Shelf: {productOptions?.shelfLocations?.find((sl:any) => sl.id === selectedShelfLocation)?.name || 'Unknown'}
                         <Button variant="ghost" size="icon" className="h-4 w-4 ml-1 hover:bg-transparent" onClick={() => setSelectedShelfLocation('all')}>
                             <span className="sr-only">Remove</span>
                             <span className="text-xs">×</span>
                         </Button>
                     </Badge>
                 )}
                 {selectedStatus !== 'all' && (
                     <Badge variant="secondary" className="gap-1 pl-2">
                         Status: {selectedStatus === 'in-stock' ? 'In Stock' : selectedStatus === 'low-stock' ? 'Low Stock' : 'Out of Stock'}
                         <Button variant="ghost" size="icon" className="h-4 w-4 ml-1 hover:bg-transparent" onClick={() => setSelectedStatus('all')}>
                             <span className="sr-only">Remove</span>
                             <span className="text-xs">×</span>
                         </Button>
                     </Badge>
                 )}
                 {selectedDepartment !== 'all' && (
                     <Badge variant="secondary" className="gap-1 pl-2">
                         Department: {selectedDepartment}
                         <Button variant="ghost" size="icon" className="h-4 w-4 ml-1 hover:bg-transparent" onClick={() => setSelectedDepartment('all')}>
                             <span className="sr-only">Remove</span>
                             <span className="text-xs">×</span>
                         </Button>
                     </Badge>
                 )}
                 {selectedAvailability !== 'all' && (
                     <Badge variant="secondary" className="gap-1 pl-2">
                         Availability: {selectedAvailability === 'available' ? 'Available' : 'Unavailable'}
                         <Button variant="ghost" size="icon" className="h-4 w-4 ml-1 hover:bg-transparent" onClick={() => setSelectedAvailability('all')}>
                             <span className="sr-only">Remove</span>
                             <span className="text-xs">×</span>
                         </Button>
                     </Badge>
                 )}

                 <Button 
                    variant="ghost" 
                    size="sm" 
                    onClick={() => {
                        // Clears the refinements only. The warehouse scope is
                        // where you are standing, not a filter to be cleared —
                        // dropping it here would move the user without asking.
                        setSelectedBrand('all');
                        setSelectedCategory('all');
                        setSelectedSupplier('all');
                        setSelectedShelfLocation('all');
                        setSelectedStatus('all');
                        setSelectedDepartment('all');
                        setSelectedAvailability('all');
                        setSearchTerm('');
                    }}
                    className="h-8 text-xs text-muted-foreground"
                >
                    Clear All
                </Button>
            </div>
        )}
      </div>

      <Card className="border-0 shadow-lg bg-card/50 backdrop-blur-sm overflow-hidden flex flex-col flex-1 min-h-0">
        <CardContent className="p-0 overflow-hidden flex flex-col flex-1 min-h-0 relative">
        <TooltipProvider>
          <Table 
            className="text-xs" 
            wrapperClassName="flex-1"
          >
            <TableHeader className="z-20">
              <TableRow className="hover:bg-transparent border-b-2 border-border">
                <TableHead className={cn(HEAD_CLASS, "w-12 hidden sm:table-cell")} />
                <TableHead className={HEAD_CLASS}>Name</TableHead>
                <TableHead className={cn(HEAD_CLASS, "hidden md:table-cell")}>Barcode</TableHead>
                <TableHead className={cn(HEAD_CLASS, "hidden sm:table-cell text-center")}>Unit</TableHead>
                <TableHead className={cn(HEAD_CLASS, "text-center")}>Stock</TableHead>
                <TableHead className={cn(HEAD_CLASS, "hidden md:table-cell text-right")}>Cost</TableHead>
                <TableHead className={cn(HEAD_CLASS, "hidden md:table-cell text-right")}>Price Levels</TableHead>
                <TableHead className={cn(HEAD_CLASS, "hidden md:table-cell text-center")}>Warehouse</TableHead>
                <TableHead className={cn(HEAD_CLASS, "hidden md:table-cell text-center")}>Shelf</TableHead>
                <TableHead className={HEAD_CLASS}>
                  Actions
                </TableHead>
              </TableRow>

            </TableHeader>
            <TableBody>
              {isLoadingProducts ? (
                Array.from({ length: 5 }).map((_, i) => <ProductSkeleton key={i} />)
              ) : (
                filteredProducts.map((product: Product) => (
                  <ProductRow
                    key={product.id}
                    product={product}
                    onProductDeleted={() => loadProducts(currentPage, pageSize)}
                    onProductUpdated={() => loadProducts(currentPage, pageSize)}
                    products={products}
                    productOptions={productOptions}
                    onOptionsRefresh={loadProductOptions}
                    lowStockThreshold={lowStockThreshold}
                    requireAdjustmentConfirmation={posSettings?.data?.requireAdjustmentConfirmation}
                    requireTransferConfirmation={posSettings?.data?.requireTransferConfirmation}
                  />
                ))
              )}
              {!isLoadingProducts && filteredProducts.length === 0 && (
                <TableRow>
                  <TableCell colSpan={10} className="h-24 text-center">
                    No products found.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </TooltipProvider>

      </CardContent>
      {/* Pagination Controls */}
      <div className="border-t bg-card/50 backdrop-blur-sm mt-auto">
        {totalProducts > 0 && (
          <div className="flex items-center justify-between px-6 py-4">
            <div className="flex-1 text-sm text-muted-foreground">
              Showing {((currentPage - 1) * pageSize) + 1} to {Math.min(currentPage * pageSize, totalProducts)} of {totalProducts} products
            </div>
            <div className="flex items-center space-x-6">
              <div className="flex items-center space-x-2">
                <Label htmlFor="page-size" className="text-sm">Rows per page:</Label>
                <Select
                  value={pageSize.toString()}
                  onValueChange={(value) => {
                    const newSize = parseInt(value);
                    setPageSize(newSize);
                    setCurrentPage(1); // Reset to first page when changing page size
                  }}
                >
                  <SelectTrigger className="w-20" id="page-size">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="5">5</SelectItem>
                    <SelectItem value="10">10</SelectItem>
                    <SelectItem value="20">20</SelectItem>
                    <SelectItem value="50">50</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-center space-x-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
                  disabled={currentPage === 1}
                >
                  Previous
                </Button>
                <div className="text-sm font-medium">
                  Page {currentPage} of {Math.ceil(totalProducts / pageSize)}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setCurrentPage(prev => Math.min(Math.ceil(totalProducts / pageSize), prev + 1))}
                  disabled={currentPage === Math.ceil(totalProducts / pageSize)}
                >
                  Next
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
      </Card>
    </div>
  );
}
