'use client';

import type { UseFormReturn } from 'react-hook-form';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { formatCurrency } from '@/lib/utils';
import { servicePriceSummary } from '@/lib/service-price-summary';

type PriceLevelRow = { levelId: string; price?: number; minQuantity?: number };

/**
 * The selling price of a SERVICE, shared by Add and Edit Product.
 *
 * A stocked product's price is typed on the Selling Units tab, which a service
 * does not have. Without these inputs the only price a service could get was
 * the auto-markup suggestion from its cost, so at a 0% markup it was saved
 * selling at cost and every report correctly showed it earning nothing.
 *
 * Prices bind to the form's top-level `priceLevels` rows (the base unit's), the
 * same place every other product type keeps them: the default level's row IS the
 * product's price and is required, the rest are optional overrides.
 */
export function ServicePriceFields({
  form,
  priceLevels,
  setBasePriceLevels,
  notifyPriceCleared,
}: {
  form: UseFormReturn<any>;
  priceLevels: any[];
  setBasePriceLevels: (rows: PriceLevelRow[]) => void;
  /** Tells the autopricer a cell was emptied on purpose, so it stays empty. */
  notifyPriceCleared?: (unitKey: string | null, levelId: string) => void;
}) {
  const rows: PriceLevelRow[] = (form.watch('priceLevels') || []).filter((r: any) => !!r?.levelId);
  const cost = form.watch('cost');
  const defaultLevel = priceLevels.find((l: any) => l.isDefault) || priceLevels[0];

  if (!defaultLevel) {
    return <p className="text-sm text-muted-foreground">Price levels are loading, or none are set up yet.</p>;
  }

  const setPrice = (levelId: string, raw: string) => {
    const next = [...rows];
    const idx = next.findIndex((r) => r.levelId === levelId);
    if (raw === '') {
      notifyPriceCleared?.(null, levelId);
      // Blank means "no override", except on the default level: that row is the
      // service's price, so it stays and fails validation until it is filled.
      if (levelId === defaultLevel.id) {
        if (idx >= 0) next[idx] = { ...next[idx], price: undefined };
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

  const price = rows.find((r) => r.levelId === defaultLevel.id)?.price;
  const errors: any = form.formState.errors;
  const showPriceError = !!(errors.price || errors.priceLevels) && !(Number(price) > 0);
  const summary = servicePriceSummary(price, cost);
  const others = priceLevels.filter((l: any) => l.id !== defaultLevel.id);

  const priceInput = (level: any, required: boolean) => {
    const id = `service-price-${level.id}`;
    return (
      <div key={level.id} className="space-y-2">
        <Label htmlFor={id}>
          {required ? 'Selling Price' : level.name}
          {required && <span aria-hidden="true" className="text-destructive"> *</span>}
        </Label>
        <Input
          id={id}
          type="number"
          step="0.01"
          min="0"
          placeholder={required ? 'e.g., 500.00' : 'No override'}
          value={rows.find((r) => r.levelId === level.id)?.price ?? ''}
          onChange={(e) => setPrice(level.id, e.target.value)}
        />
        {required && showPriceError && (
          <p className="text-sm font-medium text-destructive">Enter a selling price greater than 0.</p>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {priceInput(defaultLevel, true)}
        {summary && (
          <div className="space-y-2">
            <p className="text-sm font-medium leading-none">Profit per sale</p>
            <p className={summary.warning ? 'text-sm text-destructive' : 'text-sm'}>
              {formatCurrency(summary.profit)}
              {summary.warning && <span className="block text-xs">{summary.warning}</span>}
            </p>
          </div>
        )}
      </div>
      {others.length > 0 && (
        <div className="border-t pt-4 space-y-3">
          <p className="text-sm font-medium text-muted-foreground">Other price levels (optional)</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {others.map((l: any) => priceInput(l, false))}
          </div>
        </div>
      )}
    </div>
  );
}
