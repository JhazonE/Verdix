'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

import { logActivity } from '@/lib/client-activity-logger';
import { dispatchStockUpdate } from '@/hooks/use-live-refresh';
import { useToast } from '@/hooks/use-toast';
import { matchesNormalizedSearch, normalizeSearchTerm } from '@/lib/product-search';
import { printStockAdjustment, type AdjustmentSlipData } from '@/lib/print-stock-adjustment';
import type { Product, Supplier, Warehouse } from '@/lib/types';
import { holdsAdjustableStock, isPackage } from '@/lib/product-type';

import { getProducts } from '../../products/actions';
import { parseQuantity, parseUnitCost, type AdjustmentItem, type AdjustmentType } from './constants';

/**
 * Controller for the bulk stock adjustment screen: owns product/metadata
 * loading, the batch of pending adjustments, the per-item mutations, and the
 * submit flow. Keeps the screen and its sub-components presentational.
 */
export function useBulkAdjustment() {
  const router = useRouter();
  const { toast } = useToast();
  const searchRef = useRef<HTMLDivElement>(null);

  const [search, setSearch] = useState('');
  const [allProducts, setAllProducts] = useState<Product[]>([]);
  const [isLoadingProducts, setIsLoadingProducts] = useState(false);
  const [showResults, setShowResults] = useState(false);

  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);

  const [adjustmentType, setAdjustmentType] = useState<AdjustmentType>('add');
  const [warehouseId, setWarehouseId] = useState<string>('');
  const [targetWarehouseId, setTargetWarehouseId] = useState<string>('');
  const [supplierId, setSupplierId] = useState<string>('');
  const [referenceNo, setReferenceNo] = useState('');
  // The last value this hook suggested. Lets the mode switch replace its own
  // suggestion while never clobbering a reference the user typed themselves.
  const suggestedRef = useRef('');
  const [note, setNote] = useState('');

  const [adjustments, setAdjustments] = useState<AdjustmentItem[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);

  // Snapshot of the batch that just succeeded, kept alive for the print
  // confirmation after `adjustments` is cleared. Null means no prompt is open.
  const [printableSlip, setPrintableSlip] = useState<AdjustmentSlipData | null>(null);

  // The column only earns its width when it can actually be used: adding stock,
  // with at least one perishable product in the batch.
  const showExpirationColumn =
    adjustmentType === 'add' && adjustments.some(a => Boolean(a.product.isPerishable));

  // One delivery usually shares a single expiry, so let the user stamp them all
  // at once instead of typing the same date on every row.
  const applyExpirationToAll = (date: string) => {
    setAdjustments(prev =>
      prev.map(a => (a.product.isPerishable ? { ...a, expirationDate: date } : a))
    );
  };

  // Mobile: show config panel or list
  const [mobileView, setMobileView] = useState<'list' | 'config'>('list');
  // Mobile: show search overlay
  const [showMobileSearch, setShowMobileSearch] = useState(false);

  useEffect(() => {
    loadProducts();
    loadMetadata();
  }, []);

  // The reference identifies the transaction on the slip and in history, so
  // the field starts filled instead of blank. Re-fetched when the mode changes
  // because a transfer is numbered TRF- rather than ADJ-. Only ever overwrites
  // a previous suggestion — anything the user typed is left alone.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const type = adjustmentType === 'transfer' ? 'transfer' : 'adjustment';
        const res = await fetch(`/api/inventory/adjust/next-reference?type=${type}`);
        const payload = await res.json();
        if (cancelled || !payload.success) return;
        setReferenceNo(prev => (prev === '' || prev === suggestedRef.current ? payload.reference : prev));
        suggestedRef.current = payload.reference;
      } catch {
        // Leave the field blank and editable; a suggestion is a convenience,
        // not a requirement for submitting the batch.
      }
    })();
    return () => { cancelled = true; };
  }, [adjustmentType]);

  // Close search results when clicking outside
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) {
        setShowResults(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const loadProducts = async () => {
    setIsLoadingProducts(true);
    try {
      const data = await getProducts();
      // Services are excluded: they have no stock, so they can't be added,
      // removed, or transferred. getProducts() is shared with the general
      // inventory list, so filter here rather than in the action itself.
      //
      // A package IS offered: its wrapped (assembled) stock can be added to or
      // removed. getProducts() hands back its DERIVED stock (wrapped + what the
      // components could still supply); an adjustment moves the wrapped figure
      // only, so that is what the screen must start from for the new-stock
      // preview and the printed slip. (Transfers never take a package; see
      // `filteredProducts`.)
      setAllProducts(
        data
          .filter((p: Product) => holdsAdjustableStock(p))
          .map((p: Product) =>
            isPackage(p) ? { ...p, stock: Number((p as any).packageWrappedStock) || 0 } : p
          )
      );
    } catch (error) {
      console.error('Failed to load products:', error);
    } finally {
      setIsLoadingProducts(false);
    }
  };

  const loadMetadata = async () => {
    try {
      const [whRes, supRes] = await Promise.all([
        fetch('/api/warehouses?activeOnly=true').then(r => r.json()),
        fetch('/api/suppliers').then(r => r.json())
      ]);
      if (whRes.success) setWarehouses(whRes.data);
      if (supRes.success) setSuppliers(supRes.data);
    } catch (error) {
      console.error('Failed to load metadata:', error);
    }
  };

  const filteredProducts = useMemo(() => {
    if (!search.trim()) return [];
    let filtered = allProducts;
    // A package can be added to or removed, but never transferred between
    // warehouses: its wrapped stock is per warehouse and no transfer path moves it.
    if (adjustmentType === 'transfer') {
      filtered = filtered.filter(p => !isPackage(p));
    }
    if (warehouseId && warehouseId !== 'none') {
      filtered = filtered.filter(p => p.warehouseId === warehouseId || p.warehouse === warehouseId);
    }
    // Normalize once rather than re-lowercasing the term for every product on
    // every keystroke. Matching covers the product name plus EVERY selling
    // unit's barcode and name — see lib/product-search.ts.
    const term = normalizeSearchTerm(search);
    return filtered.filter(p => matchesNormalizedSearch(p, term)).slice(0, 40);
  }, [allProducts, search, warehouseId, adjustmentType]);

  const addProduct = (product: Product) => {
    if (adjustments.some(a => a.product.id === product.id)) {
      toast({ title: 'Already added', description: `${product.name} is already in the list.` });
      return;
    }
    // Seeded from the product's standing cost so the common case — stock coming
    // in at the price it has always cost — needs no typing. A blank cost on the
    // product stays blank here rather than being shown as a confident 0.
    const seededCost =
      product.cost === null || product.cost === undefined || !Number.isFinite(Number(product.cost))
        ? ''
        : String(Number(product.cost));
    setAdjustments(prev => [...prev, { product, quantity: '1', type: adjustmentType, unitCost: seededCost }]);
    setSearch('');
    setShowResults(false);
    setShowMobileSearch(false);
  };

  const removeAdjustment = (productId: string) => {
    setAdjustments(prev => prev.filter(a => a.product.id !== productId));
  };

  const updateAdjustment = (productId: string, updates: Partial<AdjustmentItem>) => {
    setAdjustments(prev => prev.map(a => a.product.id === productId ? { ...a, ...updates } : a));
  };

  /** Switch the batch mode and re-stamp every existing item with the new type. */
  const changeAdjustmentType = (type: AdjustmentType) => {
    setAdjustmentType(type);
    // Packages cannot be transferred: drop them from the batch rather than let
    // the whole transfer be refused at submit.
    if (type === 'transfer' && adjustments.some(a => isPackage(a.product))) {
      toast({
        title: 'Packages removed',
        description: 'Packages cannot be transferred between warehouses, so they were taken off this batch.',
      });
    }
    setAdjustments(prev =>
      prev
        .filter(a => type !== 'transfer' || !isPackage(a.product))
        .map(a => ({ ...a, type }))
    );
  };

  const handleProcessAdjustments = async () => {
    if (adjustments.length === 0) return;
    if (adjustmentType === 'transfer' && !targetWarehouseId) {
      toast({ variant: 'destructive', title: 'Target Warehouse Required', description: 'Please select a destination warehouse.' });
      return;
    }
    if (adjustmentType === 'transfer' && (!warehouseId || warehouseId === 'none')) {
      toast({ variant: 'destructive', title: 'Source Warehouse Required', description: 'Please select the source warehouse to transfer from.' });
      return;
    }
    if (adjustmentType === 'transfer' && warehouseId === targetWarehouseId) {
      toast({ variant: 'destructive', title: 'Invalid Transfer', description: 'Source and destination warehouses must be different.' });
      return;
    }

    // A line left blank or at zero moves no stock, so it is dropped here
    // rather than sent: the server already skips a zero quantity, but it would
    // still reach the printed slip as a row claiming an adjustment happened.
    const submittableAdjustments = adjustments.filter(a => parseQuantity(a.quantity) > 0);
    if (submittableAdjustments.length === 0) {
      toast({
        variant: 'destructive',
        title: 'Quantity Required',
        description: 'Enter a quantity greater than zero for at least one item.',
      });
      return;
    }

    setIsProcessing(true);
    try {
      const userSession = localStorage.getItem('mock-user-session');
      const session = userSession ? JSON.parse(userSession) : null;
      const userId = session?.uid || 'system';
      const payload = {
        adjustments: submittableAdjustments.map(a => ({
          productId: a.product.id,
          quantity: parseQuantity(a.quantity),
          // The batch memo is the reason for every line now.
          reason: note || 'Bulk Stock Adjustment',
          expirationDate: a.product.isPerishable && adjustmentType === 'add' ? (a.expirationDate || null) : null,
          unitCost: parseUnitCost(a.unitCost),
        })),
        notes: note || 'Bulk Stock Adjustment',
        userId, warehouseId, targetWarehouseId, referenceNo, supplierId, adjustmentType
      };
      const response = await fetch('/api/inventory/adjust/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (result.success) {
        await logActivity({
          action: 'ADJUST',
          module: 'INVENTORY',
          description: `Bulk stock adjustment: processed ${result.processed} item(s)`,
        });
        toast({ title: 'Bulk Adjustment Successful', description: `Processed ${result.processed} items.` });

        // Capture the slip BEFORE clearing the batch — the prompt outlives it.
        // Items the API held for approval are flagged so the slip cannot claim
        // stock moved when it has not.
        const queuedIds = new Set<string>(
          (result.queuedItems || []).map((q: any) => String(q.productId))
        );
        setPrintableSlip({
          mode: adjustmentType,
          referenceNo: referenceNo || null,
          warehouseName:
            warehouseId && warehouseId !== 'none'
              ? warehouses.find(w => w.id === warehouseId)?.name || null
              : null,
          targetWarehouseName: warehouses.find(w => w.id === targetWarehouseId)?.name || null,
          supplierName:
            supplierId && supplierId !== 'none'
              ? suppliers.find(s => s.id === supplierId)?.name || null
              : null,
          preparedBy: session?.displayName || null,
          notes: note || null,
          items: submittableAdjustments.map(a => ({
            productName: a.product.name,
            barcode: a.product.barcode || null,
            unitOfMeasure: a.product.unitOfMeasure || null,
            quantity: parseQuantity(a.quantity),
            previousStock: a.product.stock,
            expirationDate: a.expirationDate || null,
            unitCost: parseUnitCost(a.unitCost),
            pendingApproval: queuedIds.has(String(a.product.id)),
          })),
        });

        setAdjustments([]);
        dispatchStockUpdate();
        // Redirect waits for the print prompt — see confirmPrintSlip/skipPrintSlip.
      } else {
        throw new Error(result.error || 'Failed to process adjustments');
      }
    } catch (error: any) {
      toast({ variant: 'destructive', title: 'Adjustment Failed', description: error.message });
    } finally {
      setIsProcessing(false);
    }
  };

  /** Print the captured slip, then leave for the inventory list. */
  const confirmPrintSlip = async () => {
    const slip = printableSlip;
    setPrintableSlip(null);
    if (slip) {
      const printed = await printStockAdjustment(slip);
      // A blocked popup must not look like a successful print: the stock has
      // already moved, so say so rather than redirecting in silence.
      if (!printed) {
        toast({
          variant: 'destructive',
          title: 'Could not open the print window',
          description:
            'Your browser blocked the popup. The adjustment was still applied — allow popups for this site to print the slip.',
        });
      }
    }
    router.push('/inventory');
  };

  /** Decline the slip and leave, exactly as the screen behaved before. */
  const skipPrintSlip = () => {
    setPrintableSlip(null);
    router.push('/inventory');
  };

  const hasNegativeStock = adjustments.some(a => {
    const qty = parseQuantity(a.quantity);
    const newStock = a.type === 'remove' ? a.product.stock - qty : a.product.stock + qty;
    return newStock < 0;
  });

  // What the batch is worth at the costs entered. Lines with no cost captured
  // contribute nothing rather than silently being counted at the product's
  // standing cost — the total must only ever add up the figures on screen.
  const totalCostValue = adjustments.reduce((sum, a) => {
    const cost = parseUnitCost(a.unitCost);
    return cost === null ? sum : sum + cost * parseQuantity(a.quantity);
  }, 0);

  const addCount = adjustments.filter(a => a.type === 'add').length;
  const removeCount = adjustments.filter(a => a.type === 'remove').length;
  const transferCount = adjustments.filter(a => a.type === 'transfer').length;

  return {
    router,
    searchRef,
    search,
    setSearch,
    isLoadingProducts,
    showResults,
    setShowResults,
    warehouses,
    suppliers,
    adjustmentType,
    changeAdjustmentType,
    warehouseId,
    setWarehouseId,
    targetWarehouseId,
    setTargetWarehouseId,
    supplierId,
    setSupplierId,
    referenceNo,
    setReferenceNo,
    note,
    setNote,
    adjustments,
    isProcessing,
    showExpirationColumn,
    applyExpirationToAll,
    mobileView,
    setMobileView,
    showMobileSearch,
    setShowMobileSearch,
    filteredProducts,
    addProduct,
    removeAdjustment,
    updateAdjustment,
    handleProcessAdjustments,
    printableSlip,
    confirmPrintSlip,
    skipPrintSlip,
    hasNegativeStock,
    totalCostValue,
    addCount,
    removeCount,
    transferCount,
  };
}
