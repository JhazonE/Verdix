// Large Invoice layout toggles default to ON. MySQL hands the columns back as
// 0/1, so a plain `!== false` check would treat 0 as "show"; and a row that
// predates the column (NULL/undefined) must keep printing what it always did.
export function largeInvoiceFlag(value: boolean | number | null | undefined): boolean {
  if (value === null || value === undefined) return true;
  return Boolean(Number(value));
}

// The paper the Large Invoice is printed on, and where on that paper the invoice
// sits. The page is whatever the printer is loaded with; the invoice is the
// page's width less a left and a right margin, so a printer whose printable
// strip is not centred on the paper (a dot-matrix one, depending on where the
// tractors are set) can be matched by moving the margins in POS Setup.
export const LARGE_INVOICE_PAPER_SIZES = {
  // Continuous pinfeed stock for a dot-matrix printer (e.g. Epson LX-310). The
  // 9.5in includes the tractor-feed strips, so 0.75in each side is left blank by
  // default. A dot-matrix head prints at most 8in across, hence the margins.
  continuous: {
    label: '9.5 × 5.5in continuous (pinfeed)', page: '9.5in 5.5in', pageWidthIn: 9.5,
    marginY: '0', defaultLeftIn: 0.75, defaultRightIn: 0.75,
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
  /** Left and right page margins, in inches. */
  marginLeftIn: number;
  marginRightIn: number;
  /** Width the invoice is laid out at: page width less both margins. */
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
  return {
    paperSize,
    label: paper.label,
    marginLeftIn: left,
    marginRightIn: right,
    widthIn: Math.round((paper.pageWidthIn - left - right) * 100) / 100,
    sheetHeight: paper.sheetHeight,
    pageRule: `@page { size: ${paper.page}; margin: ${paper.marginY} ${right}in ${paper.marginY} ${left}in; }`,
  };
}
