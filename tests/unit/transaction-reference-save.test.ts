import assert from 'node:assert/strict';
import { changedReferences } from '../../app/(app)/settings/pos-setup/manage-transaction-reference/manage-transaction-reference-types';

// Saving the Next Reference Numbers dialog used to send every field back, so a
// sale rung up while it was open had its counter rewound and its INV number
// issued twice.
const loaded = { salesOrder: '10', salesInvoice: '100', purchaseOrder: null };

assert.deepEqual(changedReferences({ salesOrder: '10', salesInvoice: '100', purchaseOrder: '' }, loaded), {},
  'untouched fields are not sent');
assert.deepEqual(changedReferences({ salesOrder: '20', salesInvoice: '100', purchaseOrder: '' }, loaded), { salesOrder: '20' },
  'only the edited field is sent');
assert.deepEqual(changedReferences({ salesOrder: '10', salesInvoice: '100', purchaseOrder: '6' }, loaded), { purchaseOrder: '6' },
  'a suggestion for an empty counter is sent');
assert.deepEqual(changedReferences({ salesOrder: '10', salesInvoice: '', purchaseOrder: '' }, loaded), { salesInvoice: '' },
  'a cleared field is sent');

console.log('✅ transaction-reference-save.test.ts passed');
