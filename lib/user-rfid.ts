/** Staff RFID card numbers (users.rfid_code). Pure: safe to import in the browser. */

const MIN_LENGTH = 6;
const MAX_LENGTH = 100;

/** The stored form of a card number, or null when there is none. */
export function normalizeRfid(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return value.trim().toUpperCase() || null;
}

/** Why a normalized card number cannot be registered, or null when it can. */
export function rfidError(code: string): string | null {
  if (code.length < MIN_LENGTH) return `RFID number must be at least ${MIN_LENGTH} characters`;
  if (code.length > MAX_LENGTH) return `RFID number must be at most ${MAX_LENGTH} characters`;
  if (/\s/.test(code)) return 'RFID number cannot contain spaces. Tap the card again.';
  return null;
}

export const DUPLICATE_RFID_MESSAGE = 'This RFID card is already registered to another user';

/** The unique key on users.rfid_code refused the write. */
export function isDuplicateRfid(error: any): boolean {
  return error?.code === 'ER_DUP_ENTRY' && String(error.message).includes('uniq_users_rfid_code');
}
