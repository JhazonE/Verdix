'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { UseFormReturn } from 'react-hook-form';
import { Loader2, PackagePlus, Search, Wand2, X } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { TaxRate, UnitOfMeasure } from '@/lib/types';
// Pure, client-safe helpers only. lib/package-components-db (and anything else
// that imports lib/mysql) must never be imported here: it breaks `next build`.
import { packageComponentCostSum, type PackageComponent } from '@/lib/package-components';
import { matchesNormalizedSearch, normalizeSearchTerm, PRODUCT_SEARCH_DEBOUNCE_MS } from '@/lib/product-search';

import {
  getPackageComponentOptions,
  searchPackageComponentCandidates,
  type PackageComponentOption,
} from './actions';
import type { PackageComponentRow } from './add-product/product-schema';

type PriceLevelRow = { levelId: string; price?: number; minQuantity?: number };

export interface PackageContentsTabProps {
  /** Add or Edit Product's form. The recipe lives in its `packageComponents` field. */
  form: UseFormReturn<any>;
  /** The package's own id when editing; a component may not be the package itself. */
  packageId?: string;
  warehouses: { id: string; name: string; isActive?: boolean }[];
  unitsOfMeasure: UnitOfMeasure[];
  taxRates: TaxRate[];
  /** Price level DEFINITIONS (not the product's rows). */
  priceLevels: any[];
  /** Replaces the form's top-level `priceLevels` rows (the base unit's prices). */
  setBasePriceLevels: (rows: PriceLevelRow[]) => void;
  generateBarcode: () => void;
}

const peso = (n: number) =>
  `₱${n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * A quantity input that keeps the raw text while typing. Re-parsing a number
 * on every keystroke can never accept "1." on the way to "1.5".
 */
function QuantityInput({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const [raw, setRaw] = useState(() => (Number.isFinite(value) ? String(value) : ''));
  useEffect(() => {
    // Follow an outside change (a merge, a restored draft) but never fight the
    // user's own half-typed text that already parses to the same number.
    if (parseFloat(raw) !== value) setRaw(Number.isFinite(value) ? String(value) : '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <Input
      type="text"
      inputMode="decimal"
      aria-label="Quantity"
      className="h-9"
      value={raw}
      onChange={(e) => {
        const text = e.target.value;
        if (!/^\d*\.?\d{0,4}$/.test(text)) return;
        setRaw(text);
        const parsed = parseFloat(text);
        onChange(Number.isFinite(parsed) ? parsed : 0);
      }}
    />
  );
}

/**
 * Package Contents — what a Package product is made of, plus the fields that
 * make it sellable (warehouse, unit, barcode, prices), since a package has no
 * Inventory or Selling Units tab. Shared by Add and Edit Product.
 *
 * The recipe is form state (`packageComponents`), so it survives Add
 * Product's close/reopen draft and is never reset by a refetch in Edit. Each
 * row keeps its display labels beside the ids. Component details (units, cost,
 * warehouse) are a cache fetched by id — derivable data, safe to lose.
 *
 * The search only offers standard products in the package's warehouse, but
 * that is a convenience: the server re-validates every submitted row.
 */
export function PackageContentsTab({
  form,
  packageId,
  warehouses,
  unitsOfMeasure,
  taxRates,
  priceLevels,
  setBasePriceLevels,
  generateBarcode,
}: PackageContentsTabProps) {
  const rows: PackageComponentRow[] = form.watch('packageComponents') || [];
  const warehouseId: string = form.watch('warehouse') || '';
  const unitOfMeasure: string = form.watch('unitOfMeasure') || '';
  const priceLevelRows: PriceLevelRow[] = (form.watch('priceLevels') || []).filter((r: any) => !!r?.levelId);

  const setRows = (next: PackageComponentRow[]) =>
    form.setValue('packageComponents', next, {
      shouldDirty: true,
      shouldValidate: form.formState.isSubmitted,
    });

  // ─── component details cache ──────────────────────────────────────────
  const [details, setDetails] = useState<Record<string, PackageComponentOption>>({});
  // Ids asked for but not returned: the product was deleted since the recipe
  // was saved. Known-missing rather than still-loading, so the cost reads
  // "unknown" instead of waiting forever.
  const [notFound, setNotFound] = useState<Set<string>>(() => new Set());
  const [isLoadingDetails, setIsLoadingDetails] = useState(false);
  const rowIdsKey = Array.from(new Set(rows.map((r) => r.componentProductId))).sort().join('|');
  useEffect(() => {
    const missing = rowIdsKey.split('|').filter((id) => id && !details[id] && !notFound.has(id));
    if (missing.length === 0) return;
    let cancelled = false;
    setIsLoadingDetails(true);
    getPackageComponentOptions(missing)
      .then((found) => {
        if (cancelled) return;
        setDetails((prev) => {
          const next = { ...prev };
          for (const o of found) next[o.id] = o;
          return next;
        });
        const foundIds = new Set(found.map((o) => o.id));
        const gone = missing.filter((id) => !foundIds.has(id));
        if (gone.length > 0) setNotFound((prev) => new Set([...Array.from(prev), ...gone]));
      })
      .finally(() => {
        if (!cancelled) setIsLoadingDetails(false);
      });
    return () => {
      cancelled = true;
    };
    // details is read, not depended on: a fetch is needed only when the SET of
    // row ids gains one the cache lacks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowIdsKey]);

  // ─── search ───────────────────────────────────────────────────────────
  const [term, setTerm] = useState('');
  const [results, setResults] = useState<PackageComponentOption[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const searchSeq = useRef(0);
  useEffect(() => {
    const normalized = normalizeSearchTerm(term);
    if (!normalized || !warehouseId) {
      setResults([]);
      setIsSearching(false);
      return;
    }
    const seq = ++searchSeq.current;
    setIsSearching(true);
    const timer = setTimeout(() => {
      searchPackageComponentCandidates(normalized, warehouseId)
        .then((found) => {
          if (seq !== searchSeq.current) return; // a newer search superseded this one
          setResults(
            found.filter((o) => o.id !== packageId && matchesNormalizedSearch(o, normalized)),
          );
        })
        .finally(() => {
          if (seq === searchSeq.current) setIsSearching(false);
        });
    }, PRODUCT_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [term, warehouseId, packageId]);

  const addComponent = (option: PackageComponentOption) => {
    const unit = option.sellingUnits.find((u) => u.isBase) ?? option.sellingUnits[0];
    if (!unit) return;
    setDetails((prev) => ({ ...prev, [option.id]: option }));
    const existing = rows.findIndex((r) => r.sellingUnitId === unit.id);
    if (existing >= 0) {
      // The same unit twice is one row with a bigger quantity, never two rows.
      const next = [...rows];
      next[existing] = { ...next[existing], quantity: Number(next[existing].quantity) + 1 };
      setRows(next);
    } else {
      setRows([
        ...rows,
        {
          componentProductId: option.id,
          sellingUnitId: unit.id,
          quantity: 1,
          componentName: option.name,
          sellingUnitName: unit.name,
          factor: unit.factor,
        },
      ]);
    }
    setTerm('');
    setResults([]);
  };

  const changeUnit = (index: number, unitId: string) => {
    const row = rows[index];
    const unit = details[row.componentProductId]?.sellingUnits.find((u) => u.id === unitId);
    if (!unit) return;
    const clash = rows.findIndex((r, i) => i !== index && r.sellingUnitId === unitId);
    if (clash >= 0) {
      // Picking a unit another row already uses merges the two rows.
      const next = [...rows];
      next[clash] = { ...next[clash], quantity: Number(next[clash].quantity) + Number(row.quantity) };
      next.splice(index, 1);
      setRows(next);
      return;
    }
    const next = [...rows];
    next[index] = { ...row, sellingUnitId: unit.id, sellingUnitName: unit.name, factor: unit.factor };
    setRows(next);
  };

  const changeQuantity = (index: number, quantity: number) => {
    const next = [...rows];
    next[index] = { ...next[index], quantity };
    setRows(next);
  };

  const removeRow = (index: number) => setRows(rows.filter((_, i) => i !== index));

  // ─── cost (read-only) ─────────────────────────────────────────────────
  const asComponents: PackageComponent[] | null = useMemo(() => {
    const out: PackageComponent[] = [];
    for (const r of rows) {
      const d = details[r.componentProductId];
      if (!d && notFound.has(r.componentProductId)) {
        // A deleted component has no cost: the sum is unknown, not smaller.
        out.push({
          componentProductId: r.componentProductId,
          componentName: r.componentName ?? r.componentProductId,
          sellingUnitId: r.sellingUnitId,
          sellingUnitName: r.sellingUnitName ?? '',
          factor: r.factor ?? 1,
          quantity: Number(r.quantity) || 0,
          stock: 0,
          availability: 'Unavailable',
          cost: null,
          warehouseId: null,
          type: null,
        });
        continue;
      }
      if (!d) return null; // still loading: no figure rather than a wrong one
      const unit = d.sellingUnits.find((u) => u.id === r.sellingUnitId);
      out.push({
        componentProductId: r.componentProductId,
        componentName: d.name,
        sellingUnitId: r.sellingUnitId,
        sellingUnitName: unit?.name ?? r.sellingUnitName ?? '',
        factor: unit?.factor ?? r.factor ?? 1,
        quantity: Number(r.quantity) || 0,
        stock: 0,
        availability: null,
        cost: d.cost,
        warehouseId: d.warehouseId,
        type: d.type,
      });
    }
    return out;
  }, [rows, details, notFound]);
  const costSum = asComponents ? packageComponentCostSum(asComponents) : null;

  // ─── price levels (the base unit's) ───────────────────────────────────
  const defaultLevelId: string | undefined = (priceLevels.find((l: any) => l.isDefault) || priceLevels[0])?.id;
  const setLevelPrice = (levelId: string, raw: string) => {
    const next = [...priceLevelRows];
    const idx = next.findIndex((r) => r.levelId === levelId);
    if (raw === '') {
      // Blank means "no override" — except the default level, which IS the
      // package's price and must stay as a row for the user to fill in.
      if (levelId === defaultLevelId) {
        if (idx >= 0) next[idx] = { ...next[idx], price: undefined };
        else next.push({ levelId, price: undefined });
      } else if (idx >= 0) {
        next.splice(idx, 1);
      }
      setBasePriceLevels(next);
      return;
    }
    const parsed = parseFloat(raw);
    if (Number.isNaN(parsed)) return;
    if (idx >= 0) next[idx] = { ...next[idx], price: parsed };
    else next.push({ levelId, price: parsed });
    setBasePriceLevels(next);
  };

  const errors: any = form.formState.errors;
  const activeWarehouses = warehouses.filter((w) => w.isActive !== false);
  const unitOptions = unitsOfMeasure.some((u) => u.name === unitOfMeasure) || !unitOfMeasure
    ? unitsOfMeasure
    : [{ id: '__current', name: unitOfMeasure, abbreviation: unitOfMeasure } as UnitOfMeasure, ...unitsOfMeasure];

  return (
    <div className="space-y-4">
      {/* ── The package itself ─────────────────────────────────────────── */}
      <div className="bg-card border rounded-md shadow-sm overflow-hidden">
        <div className="flex items-center justify-between gap-2 px-3 py-2 bg-muted/40 border-b">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium">Package</span>
            <Badge variant="secondary">Sold as one item</Badge>
          </div>
        </div>
        <div className="p-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
          <FormField
            control={form.control}
            name="warehouse"
            render={({ field }) => (
              <FormItem>
                <FormLabel className="text-xs" required>Warehouse</FormLabel>
                <Select onValueChange={field.onChange} value={field.value || ''}>
                  <FormControl>
                    <SelectTrigger>
                      <SelectValue placeholder="Select a warehouse" />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    {activeWarehouses.map((w) => (
                      <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="unitOfMeasure"
            render={({ field }) => (
              <FormItem>
                <FormLabel className="text-xs" required>Unit of Measure</FormLabel>
                <Select onValueChange={field.onChange} value={field.value || ''}>
                  <FormControl>
                    <SelectTrigger>
                      <SelectValue placeholder="Select a unit" />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    {unitOptions.map((u) => (
                      <SelectItem key={u.id} value={u.name}>{u.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="barcode"
            render={({ field }) => (
              <FormItem>
                <FormLabel className="text-xs" required>Barcode</FormLabel>
                <div className="relative">
                  <FormControl>
                    <Input placeholder="Required" value={field.value ?? ''} onChange={field.onChange} className="pr-9" />
                  </FormControl>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="absolute right-0.5 top-1/2 h-7 w-7 -translate-y-1/2 text-muted-foreground"
                    onClick={() => generateBarcode()}
                  >
                    <Wand2 className="h-4 w-4" />
                    <span className="sr-only">Generate Barcode</span>
                  </Button>
                </div>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="vatStatus"
            render={({ field }) => (
              <FormItem>
                <FormLabel className="text-xs">VAT Status</FormLabel>
                <Select onValueChange={field.onChange} value={field.value}>
                  <FormControl>
                    <SelectTrigger>
                      <SelectValue placeholder="Select VAT status" />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    {taxRates.map((rate) => (
                      <SelectItem key={rate.id} value={rate.name}>
                        {rate.name} {rate.rate > 0 ? `(${rate.rate}%)` : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="availability"
            render={({ field }) => (
              <FormItem>
                <FormLabel className="text-xs">Availability</FormLabel>
                <Select onValueChange={field.onChange} value={field.value || 'Available'}>
                  <FormControl>
                    <SelectTrigger>
                      <SelectValue placeholder="Select availability" />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    <SelectItem value="Available">Available</SelectItem>
                    <SelectItem value="Unavailable">Unavailable</SelectItem>
                  </SelectContent>
                </Select>
                <FormMessage />
              </FormItem>
            )}
          />
          <div className="space-y-2">
            <Label className="text-xs">Cost</Label>
            <Input
              readOnly
              tabIndex={-1}
              className="bg-muted/50 text-foreground"
              value={
                rows.length === 0
                  ? '—'
                  : asComponents === null
                  ? 'Calculating…'
                  : costSum === null
                  ? 'Unknown (a component has no cost)'
                  : peso(costSum)
              }
            />
            <p className="text-[11px] text-muted-foreground">Sum of the components' current costs.</p>
          </div>
        </div>
        <div className="border-t px-3 pb-3 pt-2">
          <p className="text-xs font-medium text-muted-foreground mb-1">Price Levels</p>
          {priceLevels.length === 0 ? (
            <p className="text-xs text-muted-foreground px-1 py-2">No price levels configured.</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
              {priceLevels.map((level: any) => {
                const entry = priceLevelRows.find((r) => r.levelId === level.id);
                const isRequired = level.id === defaultLevelId;
                return (
                  <div key={level.id}>
                    <Label className="text-xs text-muted-foreground">
                      {level.name}
                      {isRequired && <span className="text-destructive"> *</span>}
                    </Label>
                    <Input
                      type="number"
                      step="0.01"
                      min="0"
                      placeholder={isRequired ? 'Required' : 'No override'}
                      value={entry?.price ?? ''}
                      onChange={(e) => setLevelPrice(level.id, e.target.value)}
                    />
                  </div>
                );
              })}
            </div>
          )}
          {errors.price?.message && (
            <p className="text-sm font-medium text-destructive mt-1">{String(errors.price.message)}</p>
          )}
        </div>
      </div>

      {/* ── Contents ───────────────────────────────────────────────────── */}
      <FormField
        control={form.control}
        name="packageComponents"
        render={() => (
          <FormItem className="rounded-md border p-4 space-y-3">
            <div>
              <h4 className="text-sm font-medium leading-none">Package Contents</h4>
              <p className="text-sm text-muted-foreground mt-1">
                Products from the package's warehouse. Each sale deducts these quantities from their stock.
              </p>
            </div>

            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                className="pl-8"
                placeholder={warehouseId ? 'Search a product by name or barcode…' : "Pick the package's warehouse first"}
                disabled={!warehouseId}
                value={term}
                onChange={(e) => setTerm(e.target.value)}
              />
              {isSearching && (
                <Loader2 className="absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground" />
              )}
            </div>
            {normalizeSearchTerm(term) && !isSearching && (
              <div className="max-h-48 overflow-y-auto rounded-md border divide-y">
                {results.length === 0 ? (
                  <p className="px-3 py-2 text-sm text-muted-foreground">No standard products in this warehouse match.</p>
                ) : (
                  results.map((o) => (
                    <button
                      key={o.id}
                      type="button"
                      onClick={() => addComponent(o)}
                      disabled={o.sellingUnits.length === 0}
                      className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-muted/60 disabled:opacity-50"
                    >
                      <span className="truncate">{o.name}</span>
                      <span className="flex items-center gap-2 text-xs text-muted-foreground">
                        {o.sellingUnits.find((u) => u.isBase)?.barcode || o.barcode || ''}
                        <PackagePlus className="h-4 w-4" />
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}

            {rows.length === 0 ? (
              <div className="flex flex-col items-center justify-center p-6 text-center border-2 border-dashed rounded-lg bg-muted/50">
                <PackagePlus className="h-8 w-8 text-muted-foreground mb-2" />
                <p className="text-sm text-muted-foreground">No components yet. Search above to add the first one.</p>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="hidden sm:grid grid-cols-[1fr_9rem_6rem_6rem_2rem] gap-2 px-1">
                  <span className="text-[11px] uppercase tracking-wide text-muted-foreground">Component</span>
                  <span className="text-[11px] uppercase tracking-wide text-muted-foreground">Unit</span>
                  <span className="text-[11px] uppercase tracking-wide text-muted-foreground">Qty</span>
                  <span className="text-[11px] uppercase tracking-wide text-muted-foreground text-right">Cost</span>
                  <span />
                </div>
                {rows.map((row, index) => {
                  const d = details[row.componentProductId];
                  const unit = d?.sellingUnits.find((u) => u.id === row.sellingUnitId);
                  const factor = unit?.factor ?? row.factor ?? 1;
                  const lineCost = d && d.cost !== null ? d.cost * factor * (Number(row.quantity) || 0) : null;
                  const rowError = errors.packageComponents?.[index];
                  const warning = !d && notFound.has(row.componentProductId)
                    ? 'This product no longer exists. Remove this row.'
                    : !d
                    ? null
                    : d.type !== 'standard'
                    ? 'Not a standard product — it will be refused on save.'
                    : (d.warehouseId ?? '') !== warehouseId
                    ? 'In another warehouse — it will be refused on save.'
                    : packageId && d.id === packageId
                    ? 'A package cannot contain itself.'
                    : !unit
                    ? 'This unit no longer exists. Pick another.'
                    : null;
                  return (
                    <div key={`${row.componentProductId}:${row.sellingUnitId}`} className="bg-card border rounded-md shadow-sm px-3 py-2">
                      <div className="grid grid-cols-1 sm:grid-cols-[1fr_9rem_6rem_6rem_2rem] gap-2 items-center">
                        <span className="text-sm font-medium truncate">{d?.name ?? row.componentName ?? row.componentProductId}</span>
                        <Select value={row.sellingUnitId} onValueChange={(v) => changeUnit(index, v)}>
                          <SelectTrigger className="h-9" aria-label="Unit">
                            <SelectValue placeholder={row.sellingUnitName ?? 'Unit'} />
                          </SelectTrigger>
                          <SelectContent>
                            {(d?.sellingUnits ?? []).map((u) => (
                              <SelectItem key={u.id} value={u.id}>
                                {u.name}{u.factor !== 1 ? ` (${u.factor})` : ''}
                              </SelectItem>
                            ))}
                            {!unit && (
                              <SelectItem value={row.sellingUnitId} disabled>
                                {row.sellingUnitName ?? 'Unknown unit'}
                              </SelectItem>
                            )}
                          </SelectContent>
                        </Select>
                        <QuantityInput value={Number(row.quantity)} onChange={(n) => changeQuantity(index, n)} />
                        <span className="text-sm text-right tabular-nums text-muted-foreground">
                          {!d ? (isLoadingDetails ? '…' : '—') : lineCost === null ? 'No cost' : peso(lineCost)}
                        </span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-muted-foreground hover:text-destructive"
                          onClick={() => removeRow(index)}
                        >
                          <X className="h-4 w-4" />
                          <span className="sr-only">Remove component</span>
                        </Button>
                      </div>
                      {warning && <p className="text-xs text-amber-600 mt-1">{warning}</p>}
                      {rowError && (
                        <p className="text-xs font-medium text-destructive mt-1">
                          {String(rowError.quantity?.message ?? rowError.sellingUnitId?.message ?? rowError.componentProductId?.message ?? '')}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            <FormMessage />
          </FormItem>
        )}
      />
    </div>
  );
}
