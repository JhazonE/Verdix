import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { matchesCustomerSearch } from '../../lib/customer-search';

// customers.contact_number is nullable, and Customer Loyalty LEFT JOINs the
// customer, so both fields can arrive as null. Searching crashed the page with
// "Cannot read properties of null (reading 'includes')".

assert.equal(
  matchesCustomerSearch('zzz', 'Juan Dela Cruz', null),
  false,
  'a null contact number does not throw when the name does not match',
);
assert.equal(
  matchesCustomerSearch('juan', 'Juan Dela Cruz', null),
  true,
  'a customer with no contact number is still found by name',
);
assert.equal(
  matchesCustomerSearch('0917', null, '09171234567'),
  true,
  'a missing name still allows a contact match',
);
assert.equal(matchesCustomerSearch('juan', null, null), false);
assert.equal(matchesCustomerSearch('JUAN', 'Juan Dela Cruz', ''), true, 'case-insensitive');
assert.equal(matchesCustomerSearch('', null, null), true, 'an empty term matches everything');

// Both customer pages must go through the shared matcher.
for (const file of [
  'app/(app)/customer/loyalty/page.tsx',
  'app/(app)/customer/balances/use-customer-balances.ts',
]) {
  const source = fs.readFileSync(path.join(__dirname, '../..', file), 'utf8');
  assert.ok(source.includes('matchesCustomerSearch('), `${file} uses matchesCustomerSearch`);
}

console.log('✓ customer search tolerates missing name/contact number');
