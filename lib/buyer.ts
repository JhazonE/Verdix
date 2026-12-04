/**
 * The buyer a sales invoice is issued to. Filed with the sale as a snapshot and
 * printed by every receipt layout; a row with nothing to show prints ruled blank
 * so it can be written by hand. Pure and client-safe.
 */
export interface BuyerDetails {
  name: string;
  address: string;
  tin: string;
  businessStyle: string;
}

/** Print order and labels, shared by every layout. */
export const BUYER_ROWS: ReadonlyArray<[keyof BuyerDetails, string]> = [
  ['name', 'Sold To'],
  ['address', 'Address'],
  ['tin', 'TIN'],
  ['businessStyle', 'Business Style'],
];

/** Column widths of the sales_transactions snapshot. */
export const BUYER_MAX_LENGTH: Readonly<Record<keyof BuyerDetails, number>> = {
  name: 150,
  address: 255,
  tin: 50,
  businessStyle: 150,
};

export function normalizeBuyer(input: unknown): BuyerDetails {
  const source = (input ?? {}) as Record<string, unknown>;
  const text = (key: keyof BuyerDetails) =>
    typeof source[key] === 'string' ? (source[key] as string).trim().slice(0, BUYER_MAX_LENGTH[key]) : '';
  return { name: text('name'), address: text('address'), tin: text('tin'), businessStyle: text('businessStyle') };
}

interface CustomerLike {
  id?: string;
  name?: string;
  address?: string;
  billingAddress?: string;
  tin?: string;
  businessStyle?: string;
}

function isWalkIn(customer: CustomerLike): boolean {
  if (customer.id) return customer.id === 'walk-in';
  return /^walk-?in( customer)?$/i.test((customer.name ?? '').trim());
}

/** The sale's customer as the slip names them: picked from the customer list, else a walk-in. */
export function slipCustomerName(customer?: CustomerLike | null): string {
  const name = customer && !isWalkIn(customer) ? (customer.name ?? '').trim() : '';
  return name || 'Walk-in Customer';
}

export function buyerFromCustomer(customer?: CustomerLike | null): BuyerDetails {
  if (!customer || isWalkIn(customer)) return normalizeBuyer(null);
  return normalizeBuyer({
    name: customer.name,
    address: customer.billingAddress?.trim() || customer.address,
    tin: customer.tin,
    businessStyle: customer.businessStyle,
  });
}

/** What was filed with the sale; the customer record only when nothing was. */
export function resolveBuyer(sale: { buyer?: Partial<BuyerDetails> | null; customer?: CustomerLike | null }): BuyerDetails {
  return sale.buyer ? normalizeBuyer(sale.buyer) : buyerFromCustomer(sale.customer);
}

export function hasBuyerDetails(buyer: BuyerDetails): boolean {
  return BUYER_ROWS.some(([key]) => buyer[key] !== '');
}

/** One slip line per row, `columns` wide: "TIN: 123" or "TIN: ______". */
export function buyerSlipLines(buyer: BuyerDetails, columns: number): string[] {
  return BUYER_ROWS.map(([key, label]) => {
    const head = `${label}: `;
    return head + (buyer[key] || '_'.repeat(Math.max(6, columns - head.length)));
  });
}
