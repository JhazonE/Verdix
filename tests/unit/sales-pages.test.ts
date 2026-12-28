import assert from 'node:assert/strict';
import { appendPage, refreshFirstPage, type SalesPages } from '../../app/(app)/pos/transaction-search/sales-pages';

const pages = (ids: string, nextCursor: string | null): SalesPages<{ id: string }> => ({
  sales: ids.split('').map((id) => ({ id })), nextCursor,
});
const show = (p: SalesPages<{ id: string }>) => [p.sales.map((s) => s.id).join(''), p.nextCursor];

assert.deepEqual(show(appendPage(pages('zyx', 'x'), pages('xwv', 'v'))), ['zyxwv', 'v']);

const scrolled = pages('ihgfed', 'd');
// Nothing changed: the older pages stay.
assert.deepEqual(show(refreshFirstPage(scrolled, pages('ihg', 'g'))), ['ihgfed', 'd']);
// A new sale appears on top.
assert.deepEqual(show(refreshFirstPage(scrolled, pages('jih', 'h'))), ['jihgfed', 'd']);
// A voided sale drops out.
assert.deepEqual(show(refreshFirstPage(scrolled, pages('igf', 'f'))), ['igfed', 'd']);
// Everything on the page is new: what lies between is unknown, so start over.
assert.deepEqual(show(refreshFirstPage(scrolled, pages('zyx', 'x'))), ['zyx', 'x']);
// The first page is the whole list.
assert.deepEqual(show(refreshFirstPage(scrolled, pages('ih', null))), ['ih', null]);

console.log('✓ sales-pages');
