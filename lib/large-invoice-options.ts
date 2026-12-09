// Large Invoice layout toggles default to ON. MySQL hands the columns back as
// 0/1, so a plain `!== false` check would treat 0 as "show"; and a row that
// predates the column (NULL/undefined) must keep printing what it always did.
export function largeInvoiceFlag(value: boolean | number | null | undefined): boolean {
  if (value === null || value === undefined) return true;
  return Boolean(Number(value));
}

// The paper the Large Invoice is printed on. The invoice body is always laid
// out 8in wide; each size only decides the page the browser asks the printer
// for, and the side margins that centre that 8in on it.
export const LARGE_INVOICE_PAPER_SIZES = {
  // Continuous pinfeed stock for a dot-matrix printer (e.g. Epson LX-310). The
  // 9.5in includes the tractor-feed strips, so 0.75in each side is left blank.
  // sheetHeight is the height left for the invoice once the page's top and
  // bottom margins are taken; the preview outlines it, the print never uses it.
  continuous: { label: '9.5 × 5.5in continuous (pinfeed)', page: '9.5in 5.5in', margin: '0 0.75in', sheetHeight: '5.5in' },
  // Plain Letter cut sheet, 8.5 × 11in: 0.25in each side leaves the 8in body.
  letter: { label: 'Letter (8.5 × 11in)', page: 'letter', margin: '0.25in 0.25in', sheetHeight: '10.5in' },
} as const;

export type LargeInvoicePaperSize = keyof typeof LARGE_INVOICE_PAPER_SIZES;

export const DEFAULT_LARGE_INVOICE_PAPER_SIZE: LargeInvoicePaperSize = 'continuous';

// Anything unrecognised (NULL from a row that predates the column, a typo) falls
// back to continuous, which is what every install printed before this setting.
export function largeInvoicePaperSize(value: unknown): LargeInvoicePaperSize {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(LARGE_INVOICE_PAPER_SIZES, value)
    ? (value as LargeInvoicePaperSize)
    : DEFAULT_LARGE_INVOICE_PAPER_SIZE;
}

/** The @page rule for react-to-print's pageStyle. */
export function largeInvoicePageRule(value: unknown): string {
  const { page, margin } = LARGE_INVOICE_PAPER_SIZES[largeInvoicePaperSize(value)];
  return `@page { size: ${page}; margin: ${margin}; }`;
}
