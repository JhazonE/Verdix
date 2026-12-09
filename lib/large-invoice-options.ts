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
    label: '9.5 × 5.5in continuous (pinfeed)', page: '9.5in 5.5in', pageWidthIn: 9.5, pageHeightIn: 5.5,
    marginY: '0', marginTopIn: 0, defaultLeftIn: 0, defaultRightIn: 0,
    // Preview only — the print never uses these. Where the printer's own column 1
    // lands on the paper, and how far its head reaches from there, so the preview
    // can draw the invoice where it really prints and hide what the head cannot
    // reach. Measured on an Epson LX-310 against the tractor holes (Dec 2026);
    // approximate, since it moves with where the tractors are set.
    tractorStrips: true, printerOriginIn: 0.3, printableWidthIn: 8 as number | null,
  },
  // Plain Letter cut sheet, 8.5 × 11in: 0.25in each side leaves an 8in body.
  // A page printer prints where the page says, so the preview takes it as is.
  letter: {
    label: 'Letter (8.5 × 11in)', page: 'letter', pageWidthIn: 8.5, pageHeightIn: 11,
    marginY: '0.25in', marginTopIn: 0.25, defaultLeftIn: 0.25, defaultRightIn: 0.25,
    tractorStrips: false, printerOriginIn: 0, printableWidthIn: null as number | null,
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
  /** The page, in inches, and its top (= bottom) margin. */
  pageWidthIn: number;
  pageHeightIn: number;
  marginTopIn: number;
  /** Preview only: see LARGE_INVOICE_PAPER_SIZES. */
  tractorStrips: boolean;
  printerOriginIn: number;
  printableWidthIn: number | null;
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
    pageWidthIn: paper.pageWidthIn,
    pageHeightIn: paper.pageHeightIn,
    marginTopIn: paper.marginTopIn,
    tractorStrips: paper.tractorStrips,
    printerOriginIn: paper.printerOriginIn,
    printableWidthIn: paper.printableWidthIn,
    pageRule: `@page { size: ${paper.page}; margin: ${paper.marginY} ${rightIn}in ${paper.marginY} ${left}in; }`,
  };
}

export interface LargeInvoicePreviewGeometry {
  /** Pages the print will take: the invoice flows page to page. */
  pages: number;
  /** Height of invoice each page holds, inside its top and bottom margins. */
  pageBodyHeightIn: number;
  /** Where the invoice's left edge lands on the paper. */
  invoiceLeftIn: number;
  /** How much of the invoice's width the printer actually reaches. */
  visibleWidthIn: number;
  /** Width lost off the right, past the printer's reach (0 when it all prints). */
  clippedIn: number;
}

/**
 * What the preview draws, for an invoice `invoiceHeightIn` tall. Pure, so the
 * picture and the print cannot quietly disagree.
 */
export function largeInvoicePreviewGeometry(layout: LargeInvoiceLayout, invoiceHeightIn: number): LargeInvoicePreviewGeometry {
  const pageBodyHeightIn = layout.pageHeightIn - 2 * layout.marginTopIn;
  // A hair of slack so an invoice that exactly fills a page is not counted twice
  // over sub-pixel rounding.
  const pages = Math.max(1, Math.ceil((invoiceHeightIn - 0.01) / pageBodyHeightIn));
  const invoiceLeftIn = layout.printerOriginIn + layout.marginLeftIn;
  const reach = layout.printableWidthIn === null
    ? layout.widthIn
    : Math.max(0, layout.printableWidthIn - layout.marginLeftIn);
  const visibleWidthIn = Math.round(Math.min(layout.widthIn, reach) * 100) / 100;
  return {
    pages,
    pageBodyHeightIn,
    invoiceLeftIn,
    visibleWidthIn,
    clippedIn: Math.round((layout.widthIn - visibleWidthIn) * 100) / 100,
  };
}
