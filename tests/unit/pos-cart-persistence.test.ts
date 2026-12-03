import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CART_KEY,
  readSavedCart,
  writeSavedCart,
  dropSoldLines,
  clearSavedCart,
  markPaymentPending,
  clearPaymentPending,
  isPaymentPending,
} from '../../lib/pos/cart-persistence';

/**
 * A page refresh at the till must not lose what was punched — and must never
 * bring back lines that were already paid for, which would sell them twice.
 */

const fakeStore = () => {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v); },
    removeItem: (k: string) => { data.delete(k); },
  };
};

const line = (lineId: string) => ({ lineId, id: `p-${lineId}`, name: lineId, quantity: 2, price: 10 }) as any;
const walkIn = { id: 'walk-in', name: 'Walk-in Customer' } as any;
const held = [{ id: 'h1', items: [line('h')], note: 'n', timestamp: 't' }] as any;
const cart = (over: Record<string, unknown> = {}) => ({
  items: [line('a'), line('b')], selectedCustomer: walkIn, heldTransactions: [],
  editingQueueOrder: null, ...over,
}) as any;
const none = new Set<string>();

// --- the punched lines come back ---
{
  const s = fakeStore();
  writeSavedCart(s, cart({ editingQueueOrder: { dailyQueueNumber: 7 } }), none);
  const saved = readSavedCart(s)!;
  assert.deepEqual(saved.items.map(i => i.lineId), ['a', 'b']);
  assert.equal(saved.editingQueueOrder?.dailyQueueNumber, 7);
}

// --- a cart saved by the previous version still reads ---
{
  const s = fakeStore();
  s.setItem(CART_KEY, JSON.stringify({ items: [line('a')], selectedCustomer: walkIn }));
  const saved = readSavedCart(s)!;
  assert.equal(saved.items.length, 1);
  assert.deepEqual(saved.heldTransactions, []);
  assert.equal(saved.editingQueueOrder, null);
}

// --- missing or corrupt data is no cart, not a crash ---
{
  const s = fakeStore();
  assert.equal(readSavedCart(s), null);
  s.setItem(CART_KEY, '{torn');
  assert.equal(readSavedCart(s), null);
}

// --- paid lines are removed at once, held transactions stay ---
{
  const s = fakeStore();
  const customer = { id: 'c1', name: 'Ana' } as any;
  writeSavedCart(s, cart({ selectedCustomer: customer, heldTransactions: held }), none);
  dropSoldLines(s, new Set(['a', 'b']));
  const saved = readSavedCart(s)!;
  assert.deepEqual(saved.items, []);
  assert.equal(saved.selectedCustomer, null, 'the paid sale takes its customer with it');
  assert.equal(saved.heldTransactions.length, 1);
}

// --- nothing left after the sale: no saved cart at all ---
{
  const s = fakeStore();
  writeSavedCart(s, cart(), none);
  dropSoldLines(s, new Set(['a', 'b']));
  assert.equal(readSavedCart(s), null);
}

// --- a later save (re-price while the receipt prompt is up) cannot resurrect them ---
{
  const s = fakeStore();
  writeSavedCart(s, cart(), new Set(['a', 'b']));
  assert.equal(readSavedCart(s), null);
  writeSavedCart(s, cart({ items: [line('a'), line('c')] }), new Set(['a', 'b']));
  assert.deepEqual(readSavedCart(s)!.items.map(i => i.lineId), ['c']);
}

// --- payment in flight ---
{
  const s = fakeStore();
  assert.equal(isPaymentPending(s), false);
  markPaymentPending(s);
  assert.equal(isPaymentPending(s), true);
  clearPaymentPending(s);
  assert.equal(isPaymentPending(s), false);
}

// --- end of shift leaves nothing for the next login ---
{
  const s = fakeStore();
  writeSavedCart(s, cart({ heldTransactions: held }), none);
  markPaymentPending(s);
  clearSavedCart(s);
  assert.equal(readSavedCart(s), null);
  assert.equal(isPaymentPending(s), false);
}

// --- wiring: the restore runs on mount, not only at login ---
{
  const hook = readFileSync(join(process.cwd(), 'app/(app)/pos/pos-content/use-pos.ts'), 'utf8');
  const mountStart = hook.indexOf('// Restore session on mount');
  const mountEnd = hook.indexOf('// Scroll to selected item');
  assert.ok(mountStart > 0 && mountEnd > mountStart);
  assert.ok(hook.slice(mountStart, mountEnd).includes('restoreSavedCart()'),
    'a refresh keeps the user logged in, so the mount effect must restore the cart');
}

console.log('✓ pos-cart-persistence');
