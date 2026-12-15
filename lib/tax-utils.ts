export type TaxType = 'VAT' | 'NON_VAT' | 'ZERO_RATED' | 'VAT_EXEMPT';

// NAAC (RA 10699) is a discount only, with no VAT exemption: it keeps the
// product's own tax type. Must match VAT_REMOVED_DISCOUNTS in lib/line-money.ts.
const STATUTORY_VAT_EXEMPT_DISCOUNTS = new Set(['senior', 'pwd', 'solo_parent']);

/** Classifies a product's free-text `vat_status` into the four BIR tax types. */
export function mapVatStatusToTaxType(vatStatus?: string): TaxType {
  if (!vatStatus) return 'VAT';
  const status = vatStatus.toUpperCase();
  if (status.includes('SUBJECT TO 12% VAT') || status.includes('YES')) return 'VAT';
  if (status.includes('EXEMPT')) return 'VAT_EXEMPT';
  if (status.includes('ZERO RATED') || status.includes('ZERO-RATED') || status.includes('0%')) return 'ZERO_RATED';
  if (status.includes('NON-VAT') || status.includes('NON VAT') || status.includes('NO VAT')) return 'NON_VAT';
  if (status.startsWith('NO') || status.startsWith('NON')) return 'NON_VAT';
  return 'VAT';
}

/**
 * A non-VAT-registered establishment has no authority to charge output VAT, so no line it
 * sells can be VAT-able no matter how the product itself is configured. `vat_registration`
 * in `pos_settings` used to drive only the printed "NON-VAT REG TIN" header label while
 * every computation still back-computed 12% out of the price; this is the gate that makes
 * the setting mean what it says. Products set to ZERO_RATED or VAT_EXEMPT keep that
 * classification — those are distinct BIR buckets and collapsing them into NON_VAT would
 * misreport the breakdown — only VAT becomes NON_VAT.
 */
export function applyRegistrationToTaxType(taxType: TaxType, vatRegistration?: string): TaxType {
  if (vatRegistration === 'NON_VAT' && taxType === 'VAT') return 'NON_VAT';
  return taxType;
}

/**
 * RA 9994 (Senior Citizens), RA 10754 (PWD) and RA 11861 (Solo Parents) exempt the
 * qualifying purchase from VAT, not just discount it. NAAC (RA 10699) does not: its 20%
 * is taken off the VAT-inclusive price and the line stays VAT-able — the statutory discount
 * must be computed on the VAT-exclusive price. A line carrying one of these discount types
 * is therefore always VAT_EXEMPT for tax purposes, overriding the product's own tax setup.
 *
 * `vatRegistration` is applied last: a statutory discount at a non-VAT store still lands on
 * VAT_EXEMPT (the discount is what exempts it, and that is the bucket BIR wants it in),
 * while an ordinary line falls through to NON_VAT.
 */
export function resolveEffectiveTaxType(
  baseTaxType: TaxType,
  discountType?: string,
  discount?: number,
  vatRegistration?: string,
): TaxType {
  if (discountType && STATUTORY_VAT_EXEMPT_DISCOUNTS.has(discountType) && (discount || 0) > 0) {
    return 'VAT_EXEMPT';
  }
  return applyRegistrationToTaxType(baseTaxType, vatRegistration);
}

/** The four BIR tax buckets, in the order reports should present them. */
export const TAX_TYPES: TaxType[] = ['VAT', 'VAT_EXEMPT', 'ZERO_RATED', 'NON_VAT'];

/** Human labels for the buckets, matching the BIR Sales Summary's wording. */
export const TAX_TYPE_LABELS: Record<TaxType, string> = {
  VAT: 'VATable',
  VAT_EXEMPT: 'VAT Exempt',
  ZERO_RATED: 'Zero-Rated',
  NON_VAT: 'Non-VAT',
};

/** Narrows an untrusted query-param string to a TaxType, or null. */
export function parseTaxType(value?: string | null): TaxType | null {
  if (!value) return null;
  const upper = value.toUpperCase();
  return (TAX_TYPES as string[]).includes(upper) ? (upper as TaxType) : null;
}

/**
 * SQL for a line's tax bucket.
 *
 * The COALESCE is load-bearing and every reader must keep it. `tax_type` is
 * only as old as migration 148 (and, before that, the lazy ALTER in the
 * checkout route), so lines filed before it exists carry NULL. Those sales were
 * VAT-able — that is the only thing the system could charge at the time — so
 * NULL reads as 'VAT'. Omitting the COALESCE silently drops every historical
 * line from a filtered report instead of classifying it.
 *
 * @param item alias of a line-item table carrying `tax_type` (e.g. `pti`)
 */
export const taxTypeExpr = (item: string): string =>
  `COALESCE(${item}.tax_type, 'VAT')`;

/**
 * SQL predicate restricting lines to one tax bucket, for use with a single
 * bound parameter. Pass the value from `parseTaxType` so the parameter can
 * never be an arbitrary string.
 */
export const taxTypeFilterSql = (item: string): string =>
  `${taxTypeExpr(item)} = ?`;

/**
 * Output VAT contained in a set of VAT-inclusive lines: 12/112 of each VAT
 * line, nothing for VAT_EXEMPT / ZERO_RATED / NON_VAT. A line with no tax type
 * is VAT, as `taxTypeExpr` reads it. Same formula the Z-reading and BIR
 * summary apply to `pos_transaction_items`
 * (`line_total - line_total / 1.12`), so a row written with this agrees with
 * the readings built from its lines.
 *
 * Signed like the totals: negative return lines give negative VAT, which is
 * what a return row's `tax_amount` must carry so `SUM(tax_amount)` nets out
 * alongside `SUM(total_amount)`.
 */
export function vatOfLines(lines: { lineTotal: number; taxType?: string | null }[]): number {
  const vat = lines.reduce((sum, l) => {
    if ((l.taxType || 'VAT') !== 'VAT') return sum;
    const total = Number(l.lineTotal) || 0;
    return sum + (total - total / 1.12);
  }, 0);
  return Math.round(vat * 100) / 100;
}
