/**
 * Two store-wide switches from POS Setup → General → Cash Count & Readings.
 * MySQL hands TINYINT(1) back as 0/1, while the settings page holds booleans,
 * so both are read through here instead of compared directly.
 */

/** Show the Shift Settlement panel during cash count. On unless turned off. */
export function isShiftSettlementOn(value: unknown): boolean {
  return value === undefined || value === null ? true : Number(value) !== 0;
}

/** File the X, Z and Overall readings with no preview or print. Off unless turned on. */
export function isReadingSaveOnly(value: unknown): boolean {
  return value === undefined || value === null ? false : Number(value) !== 0;
}
