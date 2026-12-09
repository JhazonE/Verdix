// Large Invoice layout toggles default to ON. MySQL hands the columns back as
// 0/1, so a plain `!== false` check would treat 0 as "show"; and a row that
// predates the column (NULL/undefined) must keep printing what it always did.
export function largeInvoiceFlag(value: boolean | number | null | undefined): boolean {
  if (value === null || value === undefined) return true;
  return Boolean(Number(value));
}

// The paper the Large Invoice is printed on, and where on that paper the invoice
// sits. The invoice is laid out at most MAX_LARGE_INVOICE_WIDTH_IN wide, starting
// at the left margin; the right margin only narrows it further. A printer whose
// printable strip is not where the page says (a dot-matrix one, depending on
// where the tractors are set) can be matched by moving the margins in POS Setup.
export const LARGE_INVOICE_PAPER_SIZES = {
  // Continuous pinfeed stock for a dot-matrix printer (e.g. Epson LX-310). No
  // margin by default: the printer already starts about 0.3in in from the
  // paper's edge, and its head prints at most 8in across. With a 0.75in left
  // margin the 8in invoice ran to ~8.8in from the edge and the LX-310 dropped
  // everything past ~8.5in, the Amount column first.
  continuous: {
    label: '9.5 × 5.5in continuous (pinfeed)', page: '9.5in 5.5in', pageWidthIn: 9.5,
    marginY: '0', defaultLeftIn: 0, defaultRightIn: 0,
    // The height left for the invoice once the page's top and bottom margins are
    // taken; the preview outlines it, the print never uses it.
    sheetHeight: '5.5in',
  },
  // Plain Letter cut sheet, 8.5 × 11in: 0.25in each side leaves an 8in body.
  letter: {
    label: 'Letter (8.5 × 11in)', page: 'letter', pageWidthIn: 8.5,
    marginY: '0.25in', defaultLeftIn: 0.25, defaultRightIn: 0.25,
    sheetHeight: '10.5in',
  },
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

/** Narrowest invoice the header row still fits on one line. */
export const MIN_LARGE_INVOICE_WIDTH_IN = 5;
/** The width the invoice is designed at, and the most an 80-column dot-matrix
 *  head can print across; zero margins must not stretch it to the page width. */
export const MAX_LARGE_INVOICE_WIDTH_IN = 8;
const MAX_MARGIN_IN = 3;

// MySQL hands DECIMAL back as a string ('0.50'); the form holds whatever was
// typed. Blank, NaN, negative or absurd means "not set" and takes the default.
function marginIn(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= MAX_MARGIN_IN ? n : null;
}

export interface LargeInvoiceLayout {
  paperSize: LargeInvoicePaperSize;
  label: string;
  /** Left and right page margins, in inches, as printed: the right one is
   *  whatever is left of the page beside the invoice, never less than asked. */
  marginLeftIn: number;
  marginRightIn: number;
  /** Width the invoice is laid out at: page width less both margins, at most 8in. */
  widthIn: number;
  /** Height of the full-sheet outline the preview draws. */
  sheetHeight: string;
  /** The @page rule for react-to-print's pageStyle. */
  pageRule: string;
}

export function largeInvoiceLayout(settings: {
  largeInvoicePaperSize?: unknown;
  largeInvoiceMarginLeft?: unknown;
  largeInvoiceMarginRight?: unknown;
} | null | undefined): LargeInvoiceLayout {
  const paperSize = largeInvoicePaperSize(settings?.largeInvoicePaperSize);
  const paper = LARGE_INVOICE_PAPER_SIZES[paperSize];
  let left = marginIn(settings?.largeInvoiceMarginLeft) ?? paper.defaultLeftIn;
  let right = marginIn(settings?.largeInvoiceMarginRight) ?? paper.defaultRightIn;
  // Margins that leave no room for the invoice are a mistake, not a layout.
  if (paper.pageWidthIn - left - right < MIN_LARGE_INVOICE_WIDTH_IN) {
    left = paper.defaultLeftIn;
    right = paper.defaultRightIn;
  }
  const in2 = (n: number) => Math.round(n * 100) / 100;
  const widthIn = in2(Math.min(MAX_LARGE_INVOICE_WIDTH_IN, paper.pageWidthIn - left - right));
  // The page's right margin is whatever the invoice leaves, so the page content
  // box is exactly the invoice and nothing reflows wider than it.
  const rightIn = in2(paper.pageWidthIn - left - widthIn);
  return {
    paperSize,
    label: paper.label,
    marginLeftIn: left,
    marginRightIn: rightIn,
    widthIn,
    sheetHeight: paper.sheetHeight,
    pageRule: `@page { size: ${paper.page}; margin: ${paper.marginY} ${rightIn}in ${paper.marginY} ${left}in; }`,
  };
}
