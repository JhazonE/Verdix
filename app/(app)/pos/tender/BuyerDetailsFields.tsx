'use client';

import { useState } from 'react';
import { ChevronDown, FileText } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { BUYER_MAX_LENGTH, BUYER_ROWS, type BuyerDetails } from '@/lib/buyer';

type Props = {
  buyer: BuyerDetails;
  onChange: (buyer: BuyerDetails) => void;
};

/**
 * Who the sales invoice is issued to. Prefilled from the selected customer and
 * optional: a row left empty prints ruled blank on the invoice.
 */
export function BuyerDetailsFields({ buyer, onChange }: Props) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <div className="rounded-xl border">
      <button
        type="button"
        onClick={() => setIsOpen((open) => !open)}
        aria-expanded={isOpen}
        className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left"
      >
        <span className="flex min-w-0 items-center gap-1.5 text-sm font-bold uppercase tracking-wide text-muted-foreground">
          <FileText className="h-4 w-4 shrink-0" />
          Invoice Buyer (optional)
        </span>
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-xs text-muted-foreground">{buyer.name}</span>
          <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
        </span>
      </button>
      {isOpen && (
        <div className="space-y-3 border-t px-4 py-3">
          {BUYER_ROWS.map(([key, label]) => (
            <div key={key} className="space-y-1">
              <Label htmlFor={`buyer-${key}`} className="text-xs font-semibold">{label}</Label>
              <Input
                id={`buyer-${key}`}
                value={buyer[key]}
                maxLength={BUYER_MAX_LENGTH[key]}
                onChange={(e) => onChange({ ...buyer, [key]: e.target.value })}
                autoComplete="off"
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
