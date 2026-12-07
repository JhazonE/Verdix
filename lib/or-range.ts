/**
 * Official Receipts are no longer issued (every sale is a Sales Invoice), but
 * the readings APIs — and Z-readings already filed in the database — still
 * carry 'OR-000000' as the "no range" placeholder. A reading prints its OR
 * lines only when the period holds a real OR number filed earlier.
 */
export const EMPTY_OR_PLACEHOLDER = 'OR-000000';

export function isRealOrNumber(value: unknown): boolean {
  if (value == null) return false;
  const s = String(value).trim();
  return s !== '' && s !== EMPTY_OR_PLACEHOLDER;
}

export function hasOrRange(min: unknown, max: unknown): boolean {
  return isRealOrNumber(min) || isRealOrNumber(max);
}
