'use client';

import { useState, useMemo, useEffect, useCallback } from 'react';
import { billDenominations, coinDenominations } from './start-shift-utils';

type Options = {
  isOpen: boolean;
  onShiftStart: (totalCash: number) => void;
};

/** How the opening fund is entered: counted per denomination, or typed as one figure. */
export type StartShiftMode = 'denominations' | 'exact';

// Pesos with at most two decimals; an empty string is "nothing typed yet".
const EXACT_AMOUNT_PATTERN = /^\d*(\.\d{0,2})?$/;
const MODE_STORAGE_KEY = 'pos_start_shift_mode';

export function useStartShift({ isOpen, onShiftStart }: Options) {
  const [mode, setMode] = useState<StartShiftMode>('denominations');
  const [counts, setCounts] = useState<Record<number, number>>({});
  // Kept as the raw string the cashier typed: a number re-parsed on every
  // keystroke can never hold an in-progress "1500." on its way to "1500.50".
  const [exactAmount, setExactAmount] = useState('');

  const denominationTotal = useMemo(() => {
    return [...billDenominations, ...coinDenominations].reduce((acc, denom) => {
      return acc + (counts[denom.value] || 0) * denom.value;
    }, 0);
  }, [counts]);

  const exactTotal = useMemo(() => {
    const parsed = parseFloat(exactAmount);
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed * 100) / 100 : 0;
  }, [exactAmount]);

  // Only the active mode counts — figures left in the other tab are ignored,
  // never added on top.
  const totalCash = mode === 'exact' ? exactTotal : denominationTotal;

  const handleCountChange = useCallback((value: number, count: string) => {
    const numCount = parseInt(count, 10);
    setCounts(prev => ({
      ...prev,
      [value]: isNaN(numCount) || numCount < 0 ? 0 : numCount,
    }));
  }, []);

  const handleExactAmountChange = useCallback((raw: string) => {
    const cleaned = raw.replace(/,/g, '').trim();
    if (EXACT_AMOUNT_PATTERN.test(cleaned)) setExactAmount(cleaned);
  }, []);

  const handleStartShift = useCallback(() => {
    onShiftStart(totalCash);
  }, [totalCash, onShiftStart]);

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        handleStartShift();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, handleStartShift]);

  // The terminal remembers which way its cashiers prefer to enter the fund.
  const changeMode = useCallback((next: StartShiftMode) => {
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

  return {
    mode,
    setMode: changeMode,
    counts,
    exactAmount,
    totalCash,
    handleCountChange,
    handleExactAmountChange,
    handleStartShift,
  };
}
