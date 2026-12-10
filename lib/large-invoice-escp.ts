/**
 * The Large Invoice as plain ESC/P text, sent RAW to a dot-matrix printer
 * (Epson LX-310 and friends) through the Windows spooler.
 *
 * Why not the browser print: that path lays the invoice out in Chromium, hands
 * a rasterised page to the Windows driver, and the driver decides where it
 * lands. On the LX-310 the CSS page size and margins had no visible effect, and
 * the Amount column kept falling off the right of the 8in print head. Text
 * sent RAW is placed by the printer itself, column by column: at 12 cpi the
 * head holds exactly 96 columns, so a line built to fit them cannot be cut off,
 * and the page length set here (in lines of 1/6in) makes every form feed stop
 * on the next form's tear line.
 *
 * Pure and client-safe: no Node APIs, so the preview can render the same lines
 * the printer will get.
 */
import { format, isValid, parseISO } from 'date-fns';
import { formatQuantity } from './utils';
import { formatSINumber } from './si-number';
import { receiptLineQuantity } from './receipt-uom';
import { largeInvoiceFlag, largeInvoiceLayout } from './large-invoice-options';
import { slipCustomerName } from './buyer';
import { supplierFooterRows } from './supplier-footer';
import { lineMoney } from './line-money';
import { getAppName } from './app-name';
import type { ReceiptViewProps } from '../app/(app)/pos/receipt/receipt-types';

/**
 * This terminal's dot-matrix printer for the Large Invoice, by its Windows
 * name. Kept in localStorage because a printer name belongs to one machine,
 * not to the store. Empty means print through the browser as before.
 */
export const LARGE_INVOICE_PRINTER_KEY = 'pos_large_invoice_printer';

/** Elite pitch: 12 characters per inch, so 1 column = 1/12in. */
export const ESCP_CPI = 12;
/** Condensed pica, used for the supplier footer: 17.14 cpi. */
export const ESCP_CONDENSED_CPI = 17.14;
/** 1/6in line spacing (ESC 2): 6 lines per inch. */
export const ESCP_LPI = 6;
/** The widest line an 80-column (8in) head prints at 12 cpi. */
export const ESCP_MAX_COLS = 96;

export interface EscpRun {
  text: string;
  bold?: boolean;
}

export interface EscpLine {
  runs: EscpRun[];
  /** Printed in condensed pitch (the supplier footer). */
  condensed?: boolean;
}

export interface LargeInvoiceText {
  /** Characters per line at 12 cpi. */
  cols: number;
  /** Left margin in 12 cpi columns (ESC l). */
  leftCols: number;
  /** Characters per line in condensed pitch. */
  condensedCols: number;
  /** Form length in 1/6in lines (ESC C). */
  linesPerPage: number;
  lines: EscpLine[];
}

type SaleDetails = ReceiptViewProps['saleDetails'];
type Settings = ReceiptViewProps['settings'];

/**
 * The printer's character table is PC437: plain ASCII plus ñ/Ñ, which
 * Filipino names need. Accents are dropped (é → e), the peso sign becomes P,
 * and anything else that cannot print becomes '?'.
 */
export function escpText(value: unknown): string {
  const source = String(value ?? '').normalize('NFC').replace(/₱/g, 'P');
  let out = '';
  for (const ch of source) {
    const code = ch.codePointAt(0)!;
    if (code === 0x09 || code === 0x0a || code === 0x0d) out += ' ';
    else if (code < 0x20 || code === 0x7f) continue;
    else if (code < 0x80 || ch === 'ñ' || ch === 'Ñ') out += ch;
    else {
      const bare = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
      out += /^[\x20-\x7e]$/.test(bare) ? bare : '?';
    }
  }
  return out;
}

const cut = (s: string, w: number) => (w <= 0 ? '' : s.length > w ? s.slice(0, w) : s);
const left = (s: string, w: number) => cut(s, w).padEnd(Math.max(0, w));
const right = (s: string, w: number) => cut(s, w).padStart(Math.max(0, w));
const center = (s: string, w: number) => {
  const t = cut(s, w);
  const pad = Math.max(0, w - t.length);
  return ' '.repeat(Math.floor(pad / 2)) + t + ' '.repeat(pad - Math.floor(pad / 2));
};

/** Word-wraps to `w` columns; a word longer than a line is split. */
export function wrapText(text: string, w: number): string[] {
  if (w <= 0) return [];
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (let word of words) {
    while (word.length > w) {
      if (line) { lines.push(line); line = ''; }
      lines.push(word.slice(0, w));
      word = word.slice(w);
    }
    if (!word) continue;
    if (!line) line = word;
    else if (line.length + 1 + word.length <= w) line += ` ${word}`;
    else { lines.push(line); line = word; }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

const plain = (text: string, bold = false): EscpLine => ({ runs: [{ text, bold }] });
const money = (n: number) => (Number.isFinite(n) ? n : 0).toFixed(2);

/**
 * Builds the invoice's lines. Mirrors LargeInvoiceView field for field, so the
 * two templates carry the same information; only the typesetting differs.
 */
export function largeInvoiceText(
  saleDetails: SaleDetails,
  settings: Settings,
  now: Date = new Date(),
): LargeInvoiceText {
  const layout = largeInvoiceLayout(settings);
  const leftCols = Math.round(layout.marginLeftIn * ESCP_CPI);
  // Never past the last column the head reaches, whatever the margins say:
  // this cap is what keeps the Amount column on the paper.
  const cols = Math.max(40, Math.min(Math.floor(layout.widthIn * ESCP_CPI), ESCP_MAX_COLS - leftCols));
  const condensedCols = Math.floor((cols / ESCP_CPI) * ESCP_CONDENSED_CPI);
  const linesPerPage = Math.round(layout.pageHeightIn * ESCP_LPI);

  const { items, totalDue, change, paymentMethod, payments } = saleDetails;
  const vatRegistration = settings?.vatRegistration;
  const subTotal = items.reduce((acc, item) => acc + item.price * item.quantity, 0);
  const totalDiscount = items.reduce((acc, item) => acc + lineMoney(item, vatRegistration).discount, 0);
  const totalVatExemption = items.reduce((acc, item) => acc + lineMoney(item, vatRegistration).vatExemption, 0);
  const hasDeductions = totalVatExemption > 0 || totalDiscount > 0;
  const currentDate = saleDetails.transactionDate ? new Date(saleDetails.transactionDate) : now;
  const invoiceNumber = saleDetails.birOrNumber || formatSINumber(saleDetails.siNumber || saleDetails.orderNumber);
  const countedItems = items.reduce((acc, item) => {
    const qty = Number(item.quantity || 0);
    return acc + (Number.isInteger(qty) ? qty : 0);
  }, 0);

  const isCharge = paymentMethod?.toUpperCase() === 'CHARGE'
    || !!payments?.some(p => p.method?.toUpperCase() === 'CHARGE');
  const chargeDueDate = isCharge && saleDetails.dueDate
    ? (typeof saleDetails.dueDate === 'string' ? parseISO(saleDetails.dueDate) : saleDetails.dueDate)
    : null;
  const dueDate = chargeDueDate && isValid(chargeDueDate) ? chargeDueDate : currentDate;

  const lines: EscpLine[] = [];
  const rule = (ch = '-') => lines.push(plain(ch.repeat(cols)));

  // Header
  if (largeInvoiceFlag(settings?.largeInvoiceShowBusinessName)) {
    lines.push(plain(center(escpText(settings?.businessName || getAppName()).toUpperCase(), cols).trimEnd(), true));
  }
  for (const text of [settings?.address, settings?.contactNumber]) {
    if (!text) continue;
    for (const part of wrapText(escpText(text), cols)) lines.push(plain(center(part, cols).trimEnd()));
  }
  if (saleDetails.isReprint) {
    lines.push(plain(center('*** REPRINT ***', cols).trimEnd(), true));
    lines.push(plain(center(`Reprinted: ${format(now, 'MMM dd, yyyy h:mm a')}`, cols).trimEnd()));
  }
  rule();

  // One header row, as on the HTML sheet. Nothing in it is ever cut short:
  // the customer's name is part of the invoice. When the row is too long the
  // gaps between fields close up first, and if it still does not fit it
  // breaks onto a second line.
  const fields: Array<[string, string]> = [
    ['Reference #', escpText(invoiceNumber)],
    ['Bill To', escpText(slipCustomerName(saleDetails.customer))],
    ['Date', format(currentDate, 'MMM dd, yyyy')],
    ['Due Date', format(dueDate, 'MMM dd, yyyy')],
    ...(largeInvoiceFlag(settings?.largeInvoiceShowCashier) ? [['Cashier', escpText(saleDetails.cashierName || 'Admin')] as [string, string]] : []),
    ...(largeInvoiceFlag(settings?.largeInvoiceShowTerminal) && saleDetails.terminalName
      ? [['Terminal', escpText(saleDetails.terminalName)] as [string, string]] : []),
  ];
  const width = (sep: number) =>
    fields.reduce((acc, [label, value]) => acc + label.length + 2 + value.length, 0) + sep * (fields.length - 1);
  const gap = width(3) <= cols ? '   ' : width(2) <= cols ? '  ' : '   ';
  let row: EscpRun[] = [];
  let used = 0;
  for (const [label, value] of fields) {
    const size = label.length + 2 + value.length;
    if (size > cols) {
      // Longer than a whole line on its own (a very long name): it gets its
      // own lines, wrapped under its label.
      if (row.length) { lines.push({ runs: row }); row = []; used = 0; }
      wrapText(value, cols - label.length - 2).forEach((part, i) => {
        lines.push({ runs: [{ text: i === 0 ? `${label}: ` : ' '.repeat(label.length + 2) }, { text: part, bold: true }] });
      });
      continue;
    }
    if (row.length && used + gap.length + size > cols) {
      lines.push({ runs: row });
      row = [];
      used = 0;
    }
    if (row.length) { row.push({ text: gap }); used += gap.length; }
    row.push({ text: `${label}: ` }, { text: value, bold: true });
    used += size;
  }
  if (row.length) lines.push({ runs: row });

  // Items
  const qtyW = 12;
  const priceW = 12;
  const amountW = 14;
  const descW = cols - qtyW - priceW - amountW;
  rule();
  lines.push(plain(left('DESCRIPTION', descW) + center('QTY', qtyW) + right('PRICE', priceW) + right('AMOUNT', amountW), true));
  rule();
  for (const item of items) {
    const lineQty = receiptLineQuantity(item);
    const soldAs = lineQty.soldAs ? `${formatQuantity(lineQty.soldAs.qty)} ${lineQty.soldAs.uom}` : '';
    const name = escpText(`${item.name}${soldAs ? ` (${soldAs})` : ''}`);
    const qty = `${formatQuantity(lineQty.qty)}${lineQty.uom ? ` ${lineQty.uom}` : ''}`;
    const price = Number(item.price || 0);
    const amount = price * Number(item.quantity || 0);
    // A long name wraps under itself instead of being cut: the invoice must
    // still say what was sold.
    const nameLines = wrapText(name, descW - 1);
    lines.push(plain(left(nameLines[0], descW) + center(escpText(qty), qtyW) + right(money(price), priceW) + right(money(amount), amountW)));
    for (const more of nameLines.slice(1)) lines.push(plain(more));
  }
  rule();

  // Totals on the right; Counted Items opposite the first of them.
  const totalsW = Math.min(38, cols);
  const leftW = cols - totalsW;
  const totals: Array<[string, string, boolean]> = [];
  if (hasDeductions) {
    totals.push(['Subtotal', money(subTotal), false]);
    if (totalVatExemption > 0) totals.push(['Less VAT', `-${money(totalVatExemption)}`, false]);
    if (totalDiscount > 0) totals.push(['Less Discount', `-${money(totalDiscount)}`, false]);
  }
  totals.push(['Total', money(totalDue), true]);
  if (largeInvoiceFlag(settings?.largeInvoiceShowPayment)) {
    if (payments && payments.length > 0) {
      for (const p of payments) {
        totals.push([escpText(p.method.toUpperCase() === 'CASH' ? 'Cash' : p.method), money(Number(p.amount || 0)), false]);
        if (p.reference) totals.push(['Ref No.', escpText(p.reference), false]);
      }
    } else {
      totals.push([
        escpText(paymentMethod?.toUpperCase() === 'CASH' ? 'Cash' : paymentMethod),
        money(Number(saleDetails.amountTendered ?? (totalDue + change))),
        false,
      ]);
      if (saleDetails.paymentReference) totals.push(['Ref No.', escpText(saleDetails.paymentReference), false]);
    }
  }
  if (largeInvoiceFlag(settings?.largeInvoiceShowChange) && change > 0) {
    totals.push(['Change', money(Number(change)), true]);
  }
  const counted = largeInvoiceFlag(settings?.largeInvoiceShowCountedItems)
    ? `Counted Items: ${countedItems} (${items.length} ${items.length === 1 ? 'line' : 'lines'})`
    : '';
  totals.forEach(([label, value, bold], index) => {
    const runs: EscpRun[] = [];
    if (index === 0 && counted) runs.push({ text: left(counted, leftW), bold: true });
    else runs.push({ text: ' '.repeat(leftW) });
    const valueW = Math.max(value.length, 12);
    runs.push({ text: left(label, totalsW - valueW) + right(value, valueW), bold });
    lines.push({ runs });
  });

  // Signatures: two blank lines (1/3in) to sign in, then the lines and labels.
  lines.push(plain(''), plain(''));
  const third = Math.floor(cols / 3);
  const labels = ['PREPARED BY', 'CHECKED BY', 'RECEIVED BY'];
  lines.push(plain(labels.map(() => center('_'.repeat(third - 4), third)).join('').trimEnd()));
  lines.push(plain(labels.map(label => center(label, third)).join('').trimEnd()));

  // BIR supplier accreditation, condensed so it stays on one or two lines.
  const footer = supplierFooterRows(settings).map(([label, value]) => `${label}: ${value}`).join('  |  ');
  if (footer) {
    for (const part of wrapText(escpText(footer), condensedCols)) {
      lines.push({ runs: [{ text: center(part, condensedCols).trimEnd() }], condensed: true });
    }
  }

  return { cols, leftCols, condensedCols, linesPerPage, lines };
}

const ESC = 0x1b;

/** The bytes to spool RAW: init, page setup, the lines, then one form feed. */
export function encodeLargeInvoiceEscp(doc: LargeInvoiceText): Uint8Array {
  const bytes: number[] = [];
  const push = (...values: number[]) => bytes.push(...values);
  const text = (s: string) => {
    for (const ch of s) {
      if (ch === 'ñ') push(0xa4);
      else if (ch === 'Ñ') push(0xa5);
      else {
        const code = ch.charCodeAt(0);
        push(code >= 0x20 && code < 0x7f ? code : 0x3f);
      }
    }
  };

  push(ESC, 0x40); // ESC @  initialise; the paper's current position is the top of form
  push(ESC, 0x74, 0x01); // ESC t 1  PC437 table (ñ, Ñ)
  push(ESC, 0x32); // ESC 2  1/6in line spacing
  push(ESC, 0x43, Math.max(1, Math.min(127, doc.linesPerPage))); // ESC C n  form length in lines
  push(ESC, 0x4d); // ESC M  12 cpi
  push(ESC, 0x6c, Math.max(0, Math.min(255, doc.leftCols))); // ESC l n  left margin, in 12 cpi columns

  for (const line of doc.lines) {
    if (line.condensed) push(ESC, 0x50, 0x0f); // ESC P + SI: 10 cpi condensed = 17.14 cpi
    for (const run of line.runs) {
      if (run.bold) push(ESC, 0x45);
      text(run.text);
      if (run.bold) push(ESC, 0x46);
    }
    if (line.condensed) push(0x12, ESC, 0x4d); // DC2 cancels condensed, back to 12 cpi
    push(0x0d, 0x0a);
  }
  // Form feed to the next form's top, unless the last line already ended
  // exactly on it (a feed there would push out a blank form).
  if (doc.lines.length % doc.linesPerPage !== 0) push(0x0c);
  push(ESC, 0x40);
  return Uint8Array.from(bytes);
}

/** Base64 of the bytes, as the Electron printer bridge expects. */
export function escpBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}
