'use client';

import { RefObject, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Search, ShoppingCart } from 'lucide-react';
import { formatCartQuantity, formatStockQuantity } from '@/lib/utils';
import { formatLineDiscount } from '@/lib/discount-format';
import { lineMoney } from '@/lib/line-money';
import { calculateEffectivePriceForUnit } from '@/lib/pricing';
import { baseSellingUnitOf } from '@/lib/pos-cart-units';
import type { SaleItem } from './pos-types';

type Props = {
  inputRef: RefObject<HTMLInputElement>;
  inputValue: string;
  setInputValue: (v: string) => void;
  handleAddItemBySKU: (sku: string) => void;
  getSearchSuggestions: (query: string, limit?: number) => any[];
  findExactCodeMatch: (query: string) => any | undefined;
  handleAddItem: (product: any, matchedCode?: string, explicitUnitId?: string) => void;
  handleDefaultTender: () => void;
  setIsProductSearchOpen: (v: boolean) => void;
  items: SaleItem[];
  selectedItemId: string | null;
  setSelectedItemId: (id: string) => void;
  /** The line whose quantity was just bumped by adding a product already in the
      cart; flashed so the cashier sees the scan merged instead of adding a row. */
  bumpedLineId?: string | null;
  /** Bumps on every merge, including a repeat scan of the same line, so the
      flash element remounts and the CSS animation replays. */
  bumpedLineSeq?: number;
  /** "Quantity first": a count armed with Tab that the next added item takes. */
  pendingQty?: number | null;
  setPendingQty?: (v: number | null) => void;
  editingNameItemId: string | null;
  setEditingNameItemId: (id: string | null) => void;
  editingQtyItemId: string | null;
  setEditingQtyItemId: (id: string | null) => void;
  editingPriceItemId: string | null;
  setEditingPriceItemId: (id: string | null) => void;
  qtyDraft: string;
  setQtyDraft: (v: string) => void;
  startEditName: (id: string) => void;
  commitInlineName: (id: string, value: string) => void;
  requestInlinePriceEdit: (id: string) => void;
  commitInlinePrice: (id: string, value: string) => void;
  focusInlineQuantity: (id: string | null) => void;
  commitQty: (id: string) => void;
  isFrontliner?: boolean;
  handleSendToQueue?: () => void;
  /** Shows each suggestion's stock badge; destructured here but previously
      missing from Props, which made every call site fail to typecheck. */
  showQuantityInSearch?: boolean;
  /** Resolves a line's picked level to a display name; undefined for no pick
      or a level that has since been deleted. */
  priceLevelNameFor?: (pickedPriceLevelId?: string) => string | undefined;
  /** The cart's price level (customer's or selected) and the store default,
      so suggestions quote the price the line will actually be added at. */
  activeLevelId?: string;
  defaultLevelId?: string;
  /** Store VAT registration: a non-VAT store has no VAT to remove on SC/PWD lines. */
  vatRegistration?: string;
};

export function PosCartTable({
  inputRef, inputValue, setInputValue, handleAddItemBySKU, getSearchSuggestions, findExactCodeMatch, handleAddItem, handleDefaultTender,
  setIsProductSearchOpen, items, selectedItemId, setSelectedItemId,
  bumpedLineId, bumpedLineSeq,
  pendingQty, setPendingQty,
  editingNameItemId, setEditingNameItemId,
  editingQtyItemId, setEditingQtyItemId,
  editingPriceItemId, setEditingPriceItemId,
  qtyDraft, setQtyDraft,
  startEditName, commitInlineName, isFrontliner, handleSendToQueue, showQuantityInSearch,
  requestInlinePriceEdit, commitInlinePrice, focusInlineQuantity, commitQty,
  priceLevelNameFor,
  activeLevelId, defaultLevelId = 'retail-level', vatRegistration,
}: Props) {
  const [isSuggestOpen, setIsSuggestOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  // A scanner's own trailing Enter arrives just after the auto-add effect has
  // already cleared inputValue; without this guard that Enter falls through
  // to the "empty input" branch and opens the tender dialog unintentionally.
  const justAutoAddedRef = useRef(false);
  // The code the auto-add effect has already put in the cart.
  //
  // Two separate things would otherwise add a single scan TWICE:
  //
  //  1. The scanner's trailing Enter. The effect below calls setInputValue(''),
  //     but React batches that update, and a scanner emits its digits and its
  //     Enter within a few milliseconds. The keydown can therefore run while
  //     `inputValue` is still the pre-clear code, so the handler takes the
  //     `handleAddItemBySKU` branch and adds the same product again.
  //     justAutoAddedRef cannot catch this: it is only consulted in the
  //     already-cleared branch, which is exactly the case that is fine.
  //  2. A products refetch. findExactCodeMatch is a useCallback over
  //     `products`, and useProducts re-maps a fresh array on each 30s
  //     refetchInterval, so a refetch landing while the code is still in the
  //     box gives the effect a new identity and re-runs it on an UNCHANGED
  //     inputValue.
  //
  // A ref (not state) is required: it must be readable and writable within the
  // same commit that the racing Enter observes.
  const autoAddedCodeRef = useRef<string | null>(null);

  // A scanned barcode (or a typed exact SKU) lands as an exact code match —
  // skip the dropdown entirely and drop it straight into the cart.
  useEffect(() => {
    const code = inputValue.trim().toLowerCase();
    if (!code) {
      // The box is genuinely empty again, so the next scan of the same code is
      // a deliberate second scan and must be allowed to bump the quantity.
      autoAddedCodeRef.current = null;
      return;
    }
    if (autoAddedCodeRef.current === code) return;
    const exactMatch = findExactCodeMatch(inputValue);
    if (exactMatch) {
      setIsSuggestOpen(false);
      justAutoAddedRef.current = true;
      autoAddedCodeRef.current = code;
      handleAddItem(exactMatch, inputValue);
    }
  }, [inputValue, findExactCodeMatch, handleAddItem]);

  const suggestions = useMemo(
    () => (inputValue.trim() && !findExactCodeMatch(inputValue) ? getSearchSuggestions(inputValue) : []),
    [inputValue, getSearchSuggestions, findExactCodeMatch]
  );

  useEffect(() => {
    setHighlightedIndex(0);
    setIsSuggestOpen(suggestions.length > 0);
  }, [suggestions]);

  // The list can now hold every server match (up to 100 products), so it
  // scrolls — keep the arrow-key highlight on screen as it moves.
  const suggestListRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!isSuggestOpen) return;
    const el = suggestListRef.current?.children[highlightedIndex] as HTMLElement | undefined;
    el?.scrollIntoView({ block: 'nearest' });
  }, [highlightedIndex, isSuggestOpen]);

  const selectSuggestion = (suggestion: any) => {
    handleAddItem(suggestion.product, undefined, suggestion.unit?.id);
    setIsSuggestOpen(false);
  };

  return (
    <>
      {/* Search Bar */}
      <div className="shrink-0 z-30 relative">
        <div className="relative w-full group">
          <div className="absolute left-3 top-1/2 -translate-y-1/2 flex items-center gap-2 text-muted-foreground group-focus-within:text-primary transition-colors">
            <Search className="w-4 h-4" />
            {/* An armed multiplier MUST be visible: a forgotten count would
                otherwise silently sell N of whatever is scanned next. */}
            {!!pendingQty && (
              <span className="rounded-md bg-amber-400 px-2 py-0.5 text-sm font-bold tabular-nums text-amber-950 shadow-sm">
                {pendingQty} &times;
              </span>
            )}
          </div>
          <Input
            ref={inputRef}
            type="text"
            placeholder={pendingQty ? `Scan item to add ${pendingQty} (Esc to cancel)` : 'Scan Barcode or Enter Product SKU (Enter) · Qty + Tab'}
            className={`h-12 text-lg bg-background shadow-sm border-muted-foreground/20 focus-visible:ring-primary/20 ${pendingQty ? 'pl-[4.5rem] border-amber-400 ring-1 ring-amber-400/40' : 'pl-9'}`}
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={(e) => {
              // "Quantity first": a bare number + Tab arms that count for the
              // next item added, instead of adding anything now. Checked before
              // every other branch because the Enter/Tab branch below would
              // otherwise treat the number as a SKU to look up.
              if (e.key === 'Tab' && !e.shiftKey) {
                const raw = inputValue.trim();
                if (/^\d*\.?\d+$/.test(raw)) {
                  const qty = parseFloat(raw);
                  if (qty > 0) {
                    e.preventDefault();
                    setIsSuggestOpen(false);
                    // The number was never a product, so clear the auto-add
                    // guard too: it may have matched a barcode of "5".
                    autoAddedCodeRef.current = null;
                    justAutoAddedRef.current = false;
                    setPendingQty?.(qty);
                    setInputValue('');
                    return;
                  }
                }
                // Tab on an empty box with a count already armed cancels it,
                // so the cashier has a way out that is not "scan something".
                if (!raw && pendingQty) {
                  e.preventDefault();
                  setPendingQty?.(null);
                  return;
                }
              }
              if (e.key === 'Escape' && pendingQty) {
                e.preventDefault();
                setPendingQty?.(null);
                setInputValue('');
                return;
              }
              if (isSuggestOpen && suggestions.length > 0 && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                e.preventDefault();
                setHighlightedIndex((prev) => {
                  const delta = e.key === 'ArrowDown' ? 1 : -1;
                  return (prev + delta + suggestions.length) % suggestions.length;
                });
                return;
              }
              if (e.key === 'Escape' && isSuggestOpen) {
                e.preventDefault();
                setIsSuggestOpen(false);
                return;
              }
              if (e.key === 'Enter' || (e.key === 'Tab' && inputValue.trim())) {
                e.preventDefault();
                e.stopPropagation();
                if (inputValue.trim()) {
                  if (autoAddedCodeRef.current === inputValue.trim().toLowerCase()) {
                    // The auto-add effect already carted this exact code; this
                    // is the scanner's trailing Enter arriving before the
                    // cleared input committed. Swallow it rather than adding a
                    // second piece.
                    justAutoAddedRef.current = false;
                    autoAddedCodeRef.current = null;
                    setInputValue('');
                  } else if (isSuggestOpen && suggestions.length > 0) selectSuggestion(suggestions[highlightedIndex]);
                  else handleAddItemBySKU(inputValue);
                } else if (justAutoAddedRef.current) {
                  // Scanner's trailing Enter landing on an already-cleared box — swallow it.
                  justAutoAddedRef.current = false;
                } else if (isFrontliner) handleSendToQueue?.();
                else handleDefaultTender();
              } else if (e.key !== 'Shift' && e.key !== 'Control' && e.key !== 'Alt') {
                justAutoAddedRef.current = false;
              }
            }}
            onBlur={() => setTimeout(() => setIsSuggestOpen(false), 150)}
            onFocus={() => { if (suggestions.length > 0) setIsSuggestOpen(true); }}
            autoComplete="off"
            autoFocus
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="absolute right-2 top-1/2 -translate-y-1/2 h-8 px-2 text-muted-foreground hover:text-foreground"
            onClick={() => setIsProductSearchOpen(true)}
          >
            <kbd className="pointer-events-none inline-flex h-5 select-none items-center gap-1 rounded border bg-muted px-1.5 font-mono text-[10px] font-medium text-muted-foreground opacity-100">
              F9
            </kbd>
          </Button>

          {isSuggestOpen && suggestions.length > 0 && (
            <div ref={suggestListRef} className="absolute left-0 right-0 top-full mt-1 z-30 bg-popover border rounded-lg shadow-lg max-h-[60vh] overflow-y-auto">
              {suggestions.map((suggestion, index) => {
                const { product, unit } = suggestion;
                // Same resolver the cart uses, so a Wholesale customer sees the
                // Wholesale price here rather than the raw unit (retail) price.
                const unitPrice = calculateEffectivePriceForUnit(unit ?? baseSellingUnitOf(product), 1, activeLevelId, defaultLevelId);
                return (
                  <button
                    key={suggestion.key}
                    type="button"
                    className={`w-full flex items-center justify-between gap-3 px-3 py-2 text-left text-sm transition-colors ${index === highlightedIndex ? 'bg-primary/10' : 'hover:bg-muted/50'}`}
                    onMouseEnter={() => setHighlightedIndex(index)}
                    onMouseDown={(e) => { e.preventDefault(); selectSuggestion(suggestion); }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-medium truncate">
                        {product.name}
                        {unit && !unit.isBase && (
                          <span className="ml-1.5 text-xs font-normal text-muted-foreground">({unit.name})</span>
                        )}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {unit?.barcode || product.sellingUnits?.find((su: any) => su.isBase)?.barcode || product.barcode || ''}
                      </div>
                    </div>
                    {!!showQuantityInSearch && product.stock !== undefined && (
                      <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums ${Number(product.stock) > 0 ? 'bg-green-100 text-green-700 dark:bg-green-950/40 dark:text-green-400' : 'bg-red-100 text-red-600 dark:bg-red-950/40 dark:text-red-400'}`}>
                        {Number(product.stock) > 0 ? `${formatStockQuantity(product.stock)} ${product.unitOfMeasure ?? ''}` : 'Out of stock'}
                      </span>
                    )}
                    <div className="shrink-0 text-sm font-medium text-muted-foreground">
                      ₱{Number(unitPrice ?? 0).toLocaleString('en-PH', { minimumFractionDigits: 2 })}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Items Table */}
      <div className="flex-1 bg-background rounded-xl border shadow-sm flex flex-col overflow-hidden">
        <div className="overflow-y-auto flex-1 scroll-pt-12">
          <table className="w-full caption-bottom text-sm">
            <TableHeader className="sticky top-0 bg-muted z-20 shadow-sm">
              <TableRow className="hover:bg-transparent border-b-border/50">
                <TableHead className="w-10 pl-4" />
                <TableHead className="w-[40%] text-xs font-semibold uppercase tracking-wider text-muted-foreground">Description</TableHead>
                <TableHead className="w-[10%] text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">Unit</TableHead>
                <TableHead className="text-right text-xs font-semibold uppercase tracking-wider text-muted-foreground">Price</TableHead>
                <TableHead className="text-center w-36 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Qty</TableHead>
                <TableHead className="text-right pr-4 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Total</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="h-64 text-center">
                    <div className="flex flex-col items-center justify-center text-muted-foreground/40">
                      <ShoppingCart className="w-12 h-12 mb-2" />
                      <p className="text-lg font-medium">Cart is empty</p>
                      <p className="text-sm">Scan items or search to start sale</p>
                    </div>
                  </TableCell>
                </TableRow>
              ) : (
                items.map((item) => {
                  // Never flash a line the cashier is editing: the remount that
                  // replays the animation would discard the open input.
                  const isEditing = editingNameItemId === item.lineId
                    || editingQtyItemId === item.lineId
                    || editingPriceItemId === item.lineId;
                  const isBumped = bumpedLineId === item.lineId && !isEditing;
                  return (
                  <TableRow
                    // The seq suffix remounts only the just-bumped row, which is
                    // what restarts the flash animation on a repeat scan of the
                    // same line. Other rows keep a stable key and their state.
                    key={isBumped ? `${item.lineId}-bump-${bumpedLineSeq}` : item.lineId}
                    id={`pos-item-${item.lineId}`}
                    className={`group cursor-pointer transition-colors border-b-border/40 last:border-0 ${isBumped ? 'animate-cart-line-flash ring-1 ring-inset ring-amber-400' : selectedItemId === item.lineId ? 'bg-primary/5 hover:bg-primary/10' : 'hover:bg-muted/30'}`}
                    onClick={() => { setSelectedItemId(item.lineId); inputRef.current?.focus(); }}
                  >
                    <TableCell className="pl-4">
                      <div className={`w-2 h-2 rounded-full ${selectedItemId === item.lineId ? 'bg-primary' : 'bg-transparent border border-muted-foreground/30'}`} />
                    </TableCell>
                    <TableCell>
                      {editingNameItemId === item.lineId ? (
                        <Input
                          id={`pos-name-${item.lineId}`}
                          defaultValue={item.name}
                          className="h-8 w-full text-sm"
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') { e.preventDefault(); commitInlineName(item.lineId, (e.target as HTMLInputElement).value); inputRef.current?.focus(); }
                            else if (e.key === 'Escape') { e.preventDefault(); setEditingNameItemId(null); inputRef.current?.focus(); }
                          }}
                          onBlur={(e) => commitInlineName(item.lineId, e.target.value)}
                        />
                      ) : (
                        <div className="flex flex-col">
                          <button
                            type="button"
                            className="text-left font-medium text-sm hover:text-primary"
                            title="Edit name (F1)"
                            onClick={(e) => { e.stopPropagation(); startEditName(item.lineId); }}
                          >
                            {item.name}
                          </button>
                          {item.discount > 0 && <span className="text-[10px] text-green-600 font-medium">Discount: {formatLineDiscount(item, "₱")}</span>}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-left text-sm text-muted-foreground">
                      {item.selectedSellingUnit?.name || item.unitOfMeasure}
                    </TableCell>
                    <TableCell className="text-right font-mono text-sm">
                      {editingPriceItemId === item.lineId ? (
                        <Input
                          id={`pos-price-${item.lineId}`}
                          type="text"
                          inputMode="decimal"
                          defaultValue={item.price}
                          className="ml-auto h-8 w-24 text-right font-mono"
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') { e.preventDefault(); commitInlinePrice(item.lineId, (e.target as HTMLInputElement).value); inputRef.current?.focus(); }
                            else if (e.key === 'Escape') { e.preventDefault(); setEditingPriceItemId(null); inputRef.current?.focus(); }
                          }}
                          onBlur={(e) => commitInlinePrice(item.lineId, e.target.value)}
                        />
                      ) : (
                        <button
                          type="button"
                          className="ml-auto block rounded px-1 decoration-dotted underline-offset-2 hover:text-primary hover:underline"
                          title="Edit price (F7)"
                          onClick={(e) => { e.stopPropagation(); requestInlinePriceEdit(item.lineId); }}
                        >
                          ₱{item.price.toLocaleString('en-PH', { minimumFractionDigits: 2 })}
                          {/* A line priced off the cart's level with nothing on
                              screen saying so is a support call. A pick naming a
                              level that no longer exists renders nothing rather
                              than "undefined" — the id is kept either way. */}
                          {priceLevelNameFor?.(item.pickedPriceLevelId) && (
                            <span className="ml-1.5 rounded bg-purple-100 px-1.5 py-0.5 align-middle text-[10px] font-bold uppercase tracking-tight text-purple-700 dark:bg-purple-950/60 dark:text-purple-300">
                              {priceLevelNameFor(item.pickedPriceLevelId)}
                            </span>
                          )}
                        </button>
                      )}
                    </TableCell>
                    <TableCell className="p-0">
                      {editingQtyItemId === item.lineId ? (
                        <div className="flex items-center justify-center h-full" onClick={(e) => e.stopPropagation()}>
                          <Input
                            id={`pos-qty-${item.lineId}`}
                            type="text"
                            inputMode="decimal"
                            value={qtyDraft}
                            className="h-8 w-20 px-2 text-center font-mono"
                            onChange={(e) => setQtyDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') { e.preventDefault(); commitQty(item.lineId); inputRef.current?.focus(); }
                              else if (e.key === 'Escape') { e.preventDefault(); setQtyDraft(String(Number(item.quantity.toFixed(4)))); setEditingQtyItemId(null); inputRef.current?.focus(); }
                            }}
                            onBlur={() => commitQty(item.lineId)}
                          />
                        </div>
                      ) : (
                        <div className="flex items-center justify-center h-full">
                          <button
                            type="button"
                            className="min-w-12 rounded px-1 py-0.5 text-center font-mono text-sm font-medium hover:bg-muted hover:text-primary"
                            title="Edit quantity (F6)"
                            onClick={(e) => { e.stopPropagation(); focusInlineQuantity(item.lineId); }}
                          >
                            {/* The headline number counts the unit the line is
                                SOLD in (2 Box), because that is what the
                                cashier typed and what the price multiplies.
                                The base-unit total (24 pieces) is the detail
                                underneath, not the other way round. */}
                            {formatCartQuantity(item.quantity)}
                            {item.selectedSellingUnit && !item.selectedSellingUnit.isBase && (
                              <span className="block text-[10px] font-normal leading-tight text-muted-foreground">
                                = {formatCartQuantity(item.quantity * item.selectedSellingUnit.factor)} {item.unitOfMeasure || 'pcs'}
                              </span>
                            )}
                          </button>
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-right pr-4 font-mono font-medium">
                      ₱{lineMoney(item, vatRegistration).net.toLocaleString('en-PH', { minimumFractionDigits: 2 })}
                    </TableCell>
                  </TableRow>
                  );
                })
              )}
            </TableBody>
          </table>
        </div>
      </div>
    </>
  );
}
