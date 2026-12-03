/**
 * The till's in-progress cart, kept in localStorage so a page refresh does not
 * lose what was punched.
 *
 * The other half of that rule: lines that have been PAID FOR must leave the
 * saved cart the moment checkout succeeds, even though they stay on screen
 * until the receipt and change prompts are dismissed. Otherwise a refresh on
 * those prompts brings them back and they can be sold twice.
 */
import type { SaleItem, SuspendedTransaction } from '@/app/(app)/pos/pos-content/pos-types';
import type { Customer } from '@/lib/types';

export const CART_KEY = 'pos_current_cart';
export const PAYMENT_PENDING_KEY = 'pos_payment_pending';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface SavedCart {
  items: SaleItem[];
  selectedCustomer: Customer | null;
  heldTransactions: SuspendedTransaction[];
  /** Set while a frontliner is editing a recalled queue order. */
  editingQueueOrder: { dailyQueueNumber: number } | null;
}

export function readSavedCart(store: Store): SavedCart | null {
  const raw = store.getItem(CART_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return {
      items: parsed.items || [],
      selectedCustomer: parsed.selectedCustomer || null,
      heldTransactions: parsed.heldTransactions || [],
      editingQueueOrder: parsed.editingQueueOrder || null,
    };
  } catch {
    return null;
  }
}

const hasContent = (cart: SavedCart) =>
  cart.items.length > 0 ||
  cart.heldTransactions.length > 0 ||
  (!!cart.selectedCustomer && cart.selectedCustomer.id !== 'walk-in');

/**
 * Saves the cart, leaving out any line already paid for. An empty cart removes
 * the saved copy only when `removeWhenEmpty` — the POS passes false while it
 * has not yet restored, so a blank screen cannot erase a saved cart.
 */
export function writeSavedCart(
  store: Store,
  cart: SavedCart,
  soldLineIds: ReadonlySet<string>,
  removeWhenEmpty = true,
): void {
  const items = cart.items.filter(item => !soldLineIds.has(item.lineId));
  const allSold = cart.items.length > 0 && items.length === 0;
  const next: SavedCart = allSold
    ? { ...cart, items, selectedCustomer: null, editingQueueOrder: null }
    : { ...cart, items };

  if (hasContent(next)) store.setItem(CART_KEY, JSON.stringify(next));
  else if (removeWhenEmpty) store.removeItem(CART_KEY);
}

/** End of shift: nothing, held transactions included, carries to the next login. */
export function clearSavedCart(store: Store): void {
  store.removeItem(CART_KEY);
  store.removeItem(PAYMENT_PENDING_KEY);
}

export function dropSoldLines(store: Store, soldLineIds: ReadonlySet<string>): void {
  const saved = readSavedCart(store);
  if (saved) writeSavedCart(store, saved, soldLineIds);
}

// Set while a checkout request is out. If a refresh lands before the server
// answers, nobody knows whether the sale was filed, and the cashier has to be
// told to look before charging again.
export const markPaymentPending = (store: Store) => store.setItem(PAYMENT_PENDING_KEY, '1');
export const clearPaymentPending = (store: Store) => store.removeItem(PAYMENT_PENDING_KEY);
export const isPaymentPending = (store: Store) => store.getItem(PAYMENT_PENDING_KEY) !== null;
