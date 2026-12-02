'use client';

/**
 * Assemble / Disassemble a package product (one dialog, two modes).
 *
 * Assemble turns N × recipe of component stock into N wrapped packages;
 * Disassemble puts N wrapped packages back into their components. The server
 * action (package-assembly-actions.ts) is the authority — every refusal it
 * returns is shown verbatim. The checks here only explain up front why the
 * button is disabled.
 *
 * Client/server boundary: this file imports ONLY the actions file and the pure
 * helpers. lib/package-assembly.ts and lib/package-components-db.ts import
 * lib/mysql and must never reach a client bundle (types are erased, so an
 * `import type` from them is fine).
 */
import { useEffect, useMemo, useState } from 'react';
import { Boxes, Loader2, PackageOpen } from 'lucide-react';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { dispatchStockUpdate } from '@/hooks/use-live-refresh';
import { logActivity } from '@/lib/client-activity-logger';
import { componentQtyBase } from '@/lib/package-components';
import { isProductUnavailable } from '@/lib/product-availability';
import { cn, formatCurrency } from '@/lib/utils';
import type { Product } from '@/lib/types';

import {
  assemblePackageAction,
  disassemblePackageAction,
  getPackageComponentStockAction,
  type PackageComponentStockRow,
} from './package-assembly-actions';

export type PackageAssemblyMode = 'assemble' | 'disassemble';

/** A whole number > 0, or null. The raw text is kept separately so typing is never fought. */
function parseWholeQuantity(text: string): number | null {
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function currentUserId(): string {
  try {
    const raw = localStorage.getItem('mock-user-session');
    return raw ? JSON.parse(raw).uid || 'system' : 'system';
  } catch {
    return 'system';
  }
}

export function PackageAssemblyDialog({
  product,
  mode,
  open,
  onOpenChange,
  onSuccess,
}: {
  product: Product;
  mode: PackageAssemblyMode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess?: () => void;
}) {
  const { toast } = useToast();
  const isAssemble = mode === 'assemble';

  // Raw text, not a number: a value re-parsed on every keystroke cannot hold a
  // transient state (an emptied field), and only whole numbers are accepted.
  const [qtyText, setQtyText] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  // undefined = loading, null = could not be read (quantities only).
  const [components, setComponents] = useState<PackageComponentStockRow[] | null | undefined>(undefined);

  useEffect(() => {
    if (!open) return;
    setQtyText('');
    setNotes('');
    setComponents(undefined);
    let cancelled = false;
    getPackageComponentStockAction(product.id)
      .then((rows) => { if (!cancelled) setComponents(rows); })
      .catch(() => { if (!cancelled) setComponents(null); });
    return () => { cancelled = true; };
  }, [open, product.id]);

  const qty = parseWholeQuantity(qtyText);
  const wrapped = Math.max(Number(product.packageWrappedStock) || 0, 0);

  // Recipe rows to preview: the freshly read ones (with stock) when we have
  // them, else the recipe the list carried (no stock figures — said so below).
  const stockKnown = Array.isArray(components);
  const rows = useMemo(() => {
    if (Array.isArray(components)) return components;
    return (product.packageComponents ?? []).map((c) => ({
      componentProductId: c.componentProductId,
      componentName: c.componentName,
      sellingUnitName: c.sellingUnitName,
      factor: Number(c.factor),
      quantity: Number(c.quantity),
      stock: NaN,
      availability: null as string | null,
    }));
  }, [components, product.packageComponents]);

  /** How many whole packages the components can make right now (assemble only). */
  const maxAssemble = useMemo(() => {
    if (!stockKnown || rows.length === 0) return null;
    let min = Infinity;
    for (const c of rows) {
      const per = componentQtyBase(c, 1);
      if (!(per > 0)) return 0;
      min = Math.min(min, Math.floor(c.stock / per));
    }
    return Number.isFinite(min) ? Math.max(0, min) : 0;
  }, [rows, stockKnown]);

  // Why the submit button is off, in words. Null = go.
  const blockedReason = useMemo((): string | null => {
    if (rows.length === 0 && components !== undefined) {
      return `${product.name} has no contents set up.`;
    }
    if (isAssemble) {
      // The freshly read rows are the better witness; the list's flag only
      // stands in when they could not be read.
      const unavailable = stockKnown
        ? rows.find((c) => isProductUnavailable(c.availability))?.componentName ?? null
        : product.packageBlockedBy ?? null;
      if (unavailable) {
        return `${unavailable} is marked unavailable, so ${product.name} cannot be assembled.`;
      }
      if (qty !== null && stockKnown) {
        const short = rows.find((c) => c.stock < componentQtyBase(c, qty));
        if (short) {
          return `Not enough ${short.componentName} to assemble ${qty}: needs ${componentQtyBase(short, qty)}, only ${short.stock} in stock.`;
        }
      }
      return null;
    }
    if (wrapped <= 0) return `${product.name} has no wrapped stock to disassemble.`;
    if (qty !== null && qty > wrapped) {
      return `Only ${wrapped} ${product.name} are wrapped; cannot disassemble ${qty}.`;
    }
    return null;
  }, [rows, components, isAssemble, stockKnown, product.packageBlockedBy, product.name, qty, wrapped]);

  const canSubmit = qty !== null && blockedReason === null && !submitting && components !== undefined;

  const handleSubmit = async () => {
    if (!canSubmit || qty === null) return;
    setSubmitting(true);
    try {
      const action = isAssemble ? assemblePackageAction : disassemblePackageAction;
      const res = await action(product.id, qty, notes.trim() || undefined, currentUserId());
      if (!res.success) {
        toast({
          variant: 'destructive',
          title: isAssemble ? 'Assembly refused' : 'Disassembly refused',
          description: res.error,
        });
        return;
      }
      const costText = res.unitCost == null ? 'cost unknown' : `${formatCurrency(res.unitCost)} each`;
      toast({
        title: isAssemble ? 'Packages assembled' : 'Packages disassembled',
        description: isAssemble
          ? `Assembled ${res.quantity} ${product.name} (${costText}).`
          : `Disassembled ${res.quantity} ${product.name}; components returned to stock.`,
      });
      try {
        await logActivity({
          action: 'ADJUST',
          module: 'INVENTORY',
          description: `${isAssemble ? 'Assembled' : 'Disassembled'} ${res.quantity} "${product.name}"`,
          referenceId: String(product.id),
        });
      } catch {
        // The activity log is a convenience; the assembly itself is recorded.
      }
      onOpenChange(false);
      onSuccess?.();
      dispatchStockUpdate();
    } catch (e) {
      toast({
        variant: 'destructive',
        title: isAssemble ? 'Assembly failed' : 'Disassembly failed',
        description: 'Could not reach the server. Nothing was changed.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const previewQty = qty ?? 1;
  const title = isAssemble ? `Assemble ${product.name}` : `Disassemble ${product.name}`;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!submitting) onOpenChange(o); }}>
      <DialogContent className="sm:max-w-[600px]" data-testid={`package-${mode}-dialog`}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {isAssemble ? <Boxes className="h-5 w-5" /> : <PackageOpen className="h-5 w-5" />}
            {title}
          </DialogTitle>
          <DialogDescription>
            {isAssemble
              ? 'Takes the contents out of component stock and adds wrapped packages to this package’s own stock.'
              : 'Takes wrapped packages out of stock and returns their contents to the components.'}
            {' '}Wrapped now: {wrapped}.
            {isAssemble && maxAssemble !== null && <> Components can make up to {maxAssemble} more.</>}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <div className="space-y-2">
            <Label htmlFor={`package-${mode}-qty`}>
              {isAssemble ? 'Quantity to assemble' : 'Quantity to disassemble'}
            </Label>
            <Input
              id={`package-${mode}-qty`}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              value={qtyText}
              onChange={(e) => setQtyText(e.target.value.replace(/[^\d]/g, ''))}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleSubmit(); } }}
              placeholder="Whole packages"
              className="h-11 text-lg font-semibold"
            />
          </div>

          <div className="rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Component</TableHead>
                  <TableHead className="text-right">Per package</TableHead>
                  <TableHead className="text-right">
                    {isAssemble ? `Uses (×${previewQty})` : `Returns (×${previewQty})`}
                  </TableHead>
                  {stockKnown && <TableHead className="text-right">Stock: before → after</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {components === undefined ? (
                  <TableRow>
                    <TableCell colSpan={4} className="text-center text-sm text-muted-foreground">
                      <Loader2 className="mr-2 inline h-4 w-4 animate-spin" /> Loading components…
                    </TableCell>
                  </TableRow>
                ) : rows.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={4} className="text-center text-sm text-muted-foreground">
                      No contents set up.
                    </TableCell>
                  </TableRow>
                ) : (
                  rows.map((c) => {
                    const moved = componentQtyBase(c, previewQty);
                    const after = isAssemble ? c.stock - moved : c.stock + moved;
                    const short = isAssemble && stockKnown && after < 0;
                    return (
                      <TableRow key={`${c.componentProductId}:${c.sellingUnitName}`} data-testid="package-assembly-preview-row">
                        <TableCell className="font-medium">
                          {c.componentName}
                          {stockKnown && isProductUnavailable(c.availability) && (
                            <span className="ml-2 text-xs text-destructive">Unavailable</span>
                          )}
                        </TableCell>
                        <TableCell className="text-right text-sm text-muted-foreground">
                          {c.quantity} {c.sellingUnitName}
                          {c.factor !== 1 && <> (= {componentQtyBase(c, 1)})</>}
                        </TableCell>
                        <TableCell className="text-right">{moved}</TableCell>
                        {stockKnown && (
                          <TableCell className={cn('text-right font-mono', short && 'font-semibold text-destructive')}>
                            {c.stock} → {after}
                          </TableCell>
                        )}
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </div>
          {components === null && (
            <p className="text-xs text-muted-foreground">
              Current component stock could not be loaded, so only the quantity each package
              {isAssemble ? ' uses' : ' returns'} is shown. The server still checks stock when you submit.
            </p>
          )}
          {!isAssemble && (
            <p className="text-xs text-muted-foreground">
              Quantities are in each component&apos;s base unit and follow the current recipe. A package
              assembled under an older recipe returns exactly what it was assembled from.
            </p>
          )}
          {isAssemble && (
            <p className="text-sm text-muted-foreground" data-testid="package-assembly-cost">
              {product.packageCost != null
                ? <>Estimated cost per package: <span className="font-medium text-foreground">{formatCurrency(product.packageCost)}</span> (current component costs; the recorded cost uses the components&apos; FIFO batch costs).</>
                : <>Cost per package: unknown (a component has no cost).</>}
            </p>
          )}

          <div className="space-y-2">
            <Label htmlFor={`package-${mode}-notes`}>
              Notes <span className="font-normal text-muted-foreground">(Optional)</span>
            </Label>
            <Textarea
              id={`package-${mode}-notes`}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              maxLength={500}
            />
          </div>

          {blockedReason && (
            <p className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
              {blockedReason}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={submitting}>Cancel</Button>
          <Button
            onClick={handleSubmit}
            disabled={!canSubmit}
            variant={isAssemble ? 'default' : 'destructive'}
            data-testid={`package-${mode}-submit`}
          >
            {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {isAssemble ? 'Assemble' : 'Disassemble'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
