/**
 * What one POS line costs: the single place that turns price, quantity and
 * discount into money.
 *
 * Senior Citizen (RA 9994), PWD (RA 10754) and Solo Parent (RA 11861) sales are
 * VAT-EXEMPT as well as discounted, so on a VAT-able item the VAT comes out of
 * the shelf price FIRST and the rate applies to the remainder:
 *
 *     ₱112.00 shelf price
 *     − 12.00 VAT removed        → 100.00 VAT-exclusive
 *     − 20.00 statutory discount → ₱80.00 payable
 *
 * `discount` here is the discount alone (20.00); the VAT removed is its own
 * figure, because BIR reports them in separate columns.
 *
 * NAAC (RA 10699) is NOT in the list: it is a discount with no VAT exemption,
 * so it comes off the VAT-inclusive price and the line stays VAT-able
 * (lib/tax-utils.ts resolveEffectiveTaxType agrees).
 *
 * Pure and client-safe: the cart, the receipts and the checkout route all use
 * it, so they cannot disagree.
 */
import { applyRegistrationToTaxType, mapVatStatusToTaxType, type TaxType } from './tax-utils';
import { toCents } from './line-allocation';

const VAT_REMOVED_DISCOUNTS = new Set(['senior', 'pwd', 'solo_parent']);

export interface MoneyLine {
  price: number;
  quantity: number;
  /** Line discount as a percentage. */
  discount?: number;
  discountType?: string;
  taxType?: string;
  /** The product's free-text VAT status, used when `taxType` is absent. */
  vatStatus?: string;
  /**
   * VAT removed from this line, in pesos, as already FILED. Present on lines
   * read back from a saved sale (0 on sales filed before VAT removal existed);
   * absent on live cart lines, where it is computed.
   */
  vatExemption?: number;
}

export interface LineMoney {
  /** price × quantity: the shelf amount rung up. */
  gross: number;
  /** VAT taken out of a statutory VAT-exempt line; 0 on every other line. */
  vatExemption: number;
  /** The discount itself, excluding any VAT removed. */
  discount: number;
  /** What the customer pays. */
  net: number;
}

function computedExemption(item: MoneyLine, gross: number, pct: number, vatRegistration?: string): number {
  if (!(pct > 0) || !item.discountType || !VAT_REMOVED_DISCOUNTS.has(item.discountType)) return 0;
  const base = (item.taxType as TaxType) || mapVatStatusToTaxType(item.vatStatus);
  // Only a line that carries VAT has any to remove.
  if (applyRegistrationToTaxType(base, vatRegistration) !== 'VAT') return 0;
  return (toCents(gross) - toCents(gross / 1.12)) / 100;
}

export function lineMoney(item: MoneyLine, vatRegistration?: string): LineMoney {
  const gross = Number(item.price) * Number(item.quantity);
  const pct = Number(item.discount) || 0;
  const vatExemption = item.vatExemption != null
    ? Number(item.vatExemption) || 0
    : computedExemption(item, gross, pct, vatRegistration);

  if (vatExemption > 0) {
    // Worked in centavos so the printed rows foot exactly.
    const baseCents = toCents(gross) - toCents(vatExemption);
    const discountCents = toCents((baseCents * pct) / 10000);
    return {
      gross: toCents(gross) / 100,
      vatExemption,
      discount: discountCents / 100,
      net: (baseCents - discountCents) / 100,
    };
  }

  const discount = (gross * pct) / 100;
  return { gross, vatExemption: 0, discount, net: gross - discount };
}

/** Amount due for a cart. */
export function cartTotal(items: MoneyLine[], vatRegistration?: string): number {
  const total = items.reduce((acc, item) => acc + lineMoney(item, vatRegistration).net, 0);
  // Strips binary noise (71.43 + 71.43 = 142.86000000000001), which would
  // otherwise refuse an exact tender, without rounding sub-centavo line nets.
  return Number(total.toFixed(6));
}
