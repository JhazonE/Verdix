/**
 * SHORT/OVER on a reading, with the sign after the figure: "12.50+" over,
 * "12.50-" short, and a plain "0.00" when the drawer balances.
 *
 * Shared by the printed X-reading and its on-screen preview so the two (and the
 * e-journal, a copy of the print) cannot disagree. Pure and client-safe.
 */
export function formatShortOver(value: number | null | undefined): string {
  const cents = Math.round((Number(value) || 0) * 100);
  if (cents === 0) return '0.00';
  return `${(Math.abs(cents) / 100).toFixed(2)}${cents > 0 ? '+' : '-'}`;
}
