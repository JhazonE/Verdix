'use client';

import { useState, useMemo, useEffect, useCallback } from 'react';
import { billDenominations, coinDenominations } from './end-shift-types';

type Options = {
  isOpen: boolean;
  onShiftEnd: (data: { actualCash: number; cashDifference: number; notes: string; cashDenominations: any[] }) => void;
  startingCash: number;
  cashSales: number;
  /** Merchandise Credit slips this shift (not exchange legs) — held out of the expected cash. */
  merchandiseCreditSlip?: number;
  membershipCash: number;
  cashIn: number;
  cashOut: number;
  /** Count by denomination only, whatever mode this terminal remembered. */
  denominationsOnly?: boolean;
};

/** How the drawer is counted: per denomination, or typed as one figure. */
export type CashCountMode = 'denominations' | 'exact';

// Pesos with at most two decimals; an empty string is "nothing typed yet".
const EXACT_AMOUNT_PATTERN = /^\d*(\.\d{0,2})?$/;
const MODE_STORAGE_KEY = 'pos_end_shift_mode';

export function useEndShift({ isOpen, onShiftEnd, startingCash, cashSales, merchandiseCreditSlip = 0, membershipCash, cashIn, cashOut, denominationsOnly = false }: Options) {
  const [preferredMode, setMode] = useState<CashCountMode>('denominations');
  const mode: CashCountMode = denominationsOnly ? 'denominations' : preferredMode;
  const [counts, setCounts] = useState<Record<number, number>>({});
  // Kept as the raw string the cashier typed: a number re-parsed on every
  // keystroke can never hold an in-progress "1500." on its way to "1500.50".
  const [exactAmount, setExactAmount] = useState('');

  const denominationTotal = useMemo(
    () => [...billDenominations, ...coinDenominations].reduce((acc, d) => acc + (counts[d.value] || 0) * d.value, 0),
    [counts]
  );

  const exactTotal = useMemo(() => {
    const parsed = parseFloat(exactAmount);
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed * 100) / 100 : 0;
  }, [exactAmount]);

  // Only the active mode counts — figures left in the other tab are ignored,
  // never added on top.
  const countedCash = mode === 'exact' ? exactTotal : denominationTotal;

  const expectedCash = useMemo(
    () => startingCash + cashSales + membershipCash + cashIn - cashOut - merchandiseCreditSlip,
    [startingCash, cashSales, membershipCash, cashIn, cashOut, merchandiseCreditSlip]
  );

  const variance = useMemo(() => countedCash - expectedCash, [countedCash, expectedCash]);

  const handleCountChange = (value: number, count: string) => {
    const numCount = parseInt(count, 10);
    setCounts(prev => ({
      ...prev,
      [value]: isNaN(numCount) || numCount < 0 ? 0 : numCount,
    }));
  };

  const handleExactAmountChange = useCallback((raw: string) => {
    const cleaned = raw.replace(/,/g, '').trim();
    if (EXACT_AMOUNT_PATTERN.test(cleaned)) setExactAmount(cleaned);
  }, []);

  const handleEndShift = () => {
    onShiftEnd({
      actualCash: countedCash,
      cashDifference: variance,
      notes: `End shift variance: ${variance}`,
      // An exact-amount count has no breakdown to record; the readings show
      // "No denomination data" for it rather than an invented split.
      cashDenominations: mode === 'exact'
        ? []
        : Object.entries(counts)
            .map(([value, qty]) => ({ amount: parseFloat(value), qty, total: parseFloat(value) * qty }))
            .filter(d => d.qty > 0),
    });
  };

  // The terminal remembers which way its cashiers prefer to count.
  const changeMode = useCallback((next: CashCountMode) => {
    setMode(next);
    try { localStorage.setItem(MODE_STORAGE_KEY, next); } catch { /* storage blocked: just don't remember */ }
  }, []);

  useEffect(() => {
    if (isOpen) {
      setCounts({});
      setExactAmount('');
      let saved: string | null = null;
      try { saved = localStorage.getItem(MODE_STORAGE_KEY); } catch { /* ignore */ }
      setMode(saved === 'exact' ? 'exact' : 'denominations');
    }
  }, [isOpen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Enter') { e.preventDefault(); handleEndShift(); }
    };
    if (isOpen) window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, handleEndShift]);

  return {
    mode,
    setMode: changeMode,
    counts,
    exactAmount,
    countedCash,
    expectedCash,
    variance,
    handleCountChange,
    handleExactAmountChange,
    handleEndShift,
  };
}
