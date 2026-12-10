import assert from 'node:assert/strict';
import {
  ESCP_MAX_COLS,
  encodeLargeInvoiceEscp,
  escpBase64,
  escpText,
  largeInvoiceText,
  wrapText,
} from '../../lib/large-invoice-escp';

// The Large Invoice sent RAW to a dot-matrix printer. The browser path let the
// Windows driver place the page, and on an LX-310 the Amount column fell off
// the 8in head whatever margins were set. Here every line is built to fit the
// head's 96 columns (12 cpi), so nothing can run off the right.

const lineText = (line: { runs: { text: string }[] }) => line.runs.map(r => r.text).join('');

const sale = (overrides: Record<string, unknown> = {}) => ({
  items: [
    { name: 'Coca-Cola 1.5L', price: 85, quantity: 2, discount: 0 },
    { name: 'Piñata Extra Long Product Name That Goes On And On Past The Description Column Width', price: 1234.5, quantity: 1, discount: 0 },
  ],
  customer: null,
  totalDue: 1404.5,
  change: 95.5,
  paymentMethod: 'Cash',
  amountTendered: 1500,
  siNumber: 42,
  transactionDate: new Date('2026-12-10T09:30:00'),
  ...overrides,
});
const settings = {
  businessName: 'Tindahan ni Aling Nena',
  address: 'Cebu City',
  largeInvoiceShowBusinessName: true,
  largeInvoiceShowPayment: true,
  largeInvoiceShowChange: true,
  supplierName: 'Verdix',
  supplierTin: '000-000-000',
} as any;

// Character set: PC437 keeps ñ/Ñ, accents drop, peso becomes P.
assert.equal(escpText('Piñata ÑOÑO café ₱5'), 'Piñata ÑOÑO cafe P5');
assert.equal(escpText('a\tb\nc'), 'a b c');
assert.equal(escpText('漢'), '?');
assert.deepEqual(wrapText('one two three', 7), ['one two', 'three']);
assert.deepEqual(wrapText('abcdefghij', 4), ['abcd', 'efgh', 'ij']);

// Defaults on 9.5 x 5.5 continuous: 0 / 0 margins → 8in → all 96 columns,
// 33 lines of 1/6in per 5.5in form.
{
  const doc = largeInvoiceText(sale() as any, settings, new Date('2026-12-10T10:00:00'));
  assert.equal(doc.cols, 96);
  assert.equal(doc.leftCols, 0);
  assert.equal(doc.linesPerPage, 33);
  for (const line of doc.lines) {
    const width = line.condensed ? doc.condensedCols : doc.cols;
    assert.ok(lineText(line).length <= width, `fits: "${lineText(line)}" (${lineText(line).length} > ${width})`);
  }
  const text = doc.lines.map(lineText);
  assert.ok(text[0].includes('TINDAHAN NI ALING NENA'));
  // Amount stays on the row's right edge, at column 96.
  const cola = text.find(t => t.startsWith('Coca-Cola 1.5L'))!;
  assert.equal(cola.length, 96);
  assert.ok(cola.endsWith('170.00'));
  // The long name wraps under itself rather than being cut.
  const pinata = text.findIndex(t => t.startsWith('Piñata Extra Long'));
  assert.ok(text[pinata].endsWith('1234.50'));
  assert.ok(text[pinata + 1].includes('Width'));
  assert.ok(text.some(t => t.includes('Reference #: 000042')));
  assert.ok(text.some(t => /Total\s+1404\.50$/.test(t)));
  assert.ok(text.some(t => /Change\s+95\.50$/.test(t)));
  assert.ok(text.some(t => t.includes('PREPARED BY') && t.includes('RECEIVED BY')));
  const footer = doc.lines.find(l => l.condensed)!;
  assert.ok(lineText(footer).includes('Supplier: Verdix'));
  // A short invoice fits one form.
  assert.ok(doc.lines.length <= 33, `${doc.lines.length} lines`);
}

// A left margin moves the text right and takes columns off the line, so the
// line still ends inside the head's reach.
{
  const doc = largeInvoiceText(sale() as any, { ...settings, largeInvoiceMarginLeft: 0.5 }, new Date());
  assert.equal(doc.leftCols, 6);
  assert.equal(doc.cols, ESCP_MAX_COLS - 6);
  const narrow = largeInvoiceText(sale() as any, { ...settings, largeInvoiceMarginRight: 2 }, new Date());
  assert.equal(narrow.cols, 90); // 7.5in
}

// Letter: 11in = 66 lines.
assert.equal(largeInvoiceText(sale() as any, { ...settings, largeInvoicePaperSize: 'letter' }, new Date()).linesPerPage, 66);

// Nothing in the header row is ever cut short. At 7.5in (Right 2.0) the row
// with "Walk-in Customer" is 3 columns too long, which once printed as
// "Walk-in Custo": the gaps close up instead and the whole name prints.
{
  const doc = largeInvoiceText(sale() as any, { ...settings, largeInvoiceMarginRight: 2, largeInvoiceShowCashier: false }, new Date());
  assert.equal(doc.cols, 90);
  const text = doc.lines.map(lineText);
  const header = text.find(t => t.startsWith('Reference #'))!;
  assert.ok(header.length <= 90, header);
  assert.ok(header.includes('Bill To: Walk-in Customer  Date'), header);
  assert.ok(header.includes('Due Date: Dec 10, 2026'), header);
}
// Too long even with closed gaps: the row breaks onto a second line, whole.
{
  const name = 'Juan Dela Cruz Hardware and Construction Supply';
  const text = largeInvoiceText(sale({ customer: { id: 'c1', name } }) as any, settings, new Date()).lines.filter(l => !l.condensed).map(lineText);
  assert.ok(text.some(t => t.includes(`Bill To: ${name}`)));
  assert.ok(text.some(t => t.includes('Due Date: Dec 10, 2026')));
  assert.ok(text.every(t => t.length <= 96));
}
// Longer than a whole line on its own: wrapped under its label, every word kept.
{
  const long = 'Pinakadako nga Tindahan sa Tibuok Sugbo ug sa Kasikbit nga mga Lungsod ug Isla Corporation';
  const text = largeInvoiceText(sale({ customer: { id: 'c1', name: long } }) as any, settings, new Date()).lines.filter(l => !l.condensed).map(lineText);
  assert.ok(text.every(t => t.length <= 96));
  const start = text.findIndex(t => t.startsWith('Bill To: '));
  const joined = [text[start], text[start + 1]].map(t => t.trim()).join(' ').replace(/^Bill To: /, '');
  assert.equal(joined, long);
  assert.ok(text.some(t => t.includes('Due Date: Dec 10, 2026')));
}

// Bytes: init, PC437, 1/6in, form length 33, 12 cpi, left margin; ñ as 0xA4;
// one form feed at the end.
{
  const doc = largeInvoiceText(sale() as any, settings, new Date());
  const bytes = encodeLargeInvoiceEscp(doc);
  assert.deepEqual([...bytes.slice(0, 12)], [0x1b, 0x40, 0x1b, 0x74, 1, 0x1b, 0x32, 0x1b, 0x43, 33, 0x1b, 0x4d]);
  assert.deepEqual([...bytes.slice(12, 15)], [0x1b, 0x6c, 0]);
  assert.ok(bytes.includes(0xa4));
  assert.ok(bytes.every(b => b < 0x80 || b === 0xa4 || b === 0xa5));
  assert.equal(bytes.filter(b => b === 0x0c).length, 1);
  assert.equal(escpBase64(Uint8Array.from([0x1b, 0x40])), 'G0A=');
  // No feed when the text ends exactly on a form's top: it would eject a blank form.
  const full = encodeLargeInvoiceEscp({ ...doc, lines: Array.from({ length: 33 }, () => ({ runs: [{ text: 'x' }] })) });
  assert.equal(full.filter(b => b === 0x0c).length, 0);
}

console.log('✓ large-invoice-escp');
