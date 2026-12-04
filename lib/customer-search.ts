/**
 * Search-box matcher for customer lists. Both fields are nullable:
 * customers.contact_number has no value for many rows, and the loyalty list
 * LEFT JOINs the customer, so even the name can be missing.
 */
export function matchesCustomerSearch(
  term: string,
  name: string | null | undefined,
  contactNumber: string | null | undefined,
): boolean {
  const needle = term.toLowerCase();
  if (!needle) return true;
  return [name, contactNumber].some((value) => (value ?? '').toLowerCase().includes(needle));
}
