/**
 * A Merchandise Credit return counts toward a reading only while the sale it
 * came from is still standing.
 *
 * Voiding a sale that already has a return is a supported flow (the void puts
 * back the sold lines and then takes back what the return restored — see
 * app/api/pos/void-transaction). The void drops the ORIGINAL sale out of every
 * sales figure by its status, but the return keeps its own pos_transactions
 * row, typed 'return', untouched. A reading that sums returns by
 * transaction_type alone therefore kept deducting a refund from a sale it had
 * already removed in full:
 *
 *   sale 300, return 100, then void the sale
 *     expected  net 0     (the whole sale is off the books)
 *     reported  net -100  (sale excluded, return still deducted)
 *
 * and the same return was also what let the X-reading's void figure count the
 * voided sale twice (see x-reading/route.ts).
 *
 * `returnAlias` is the alias of the pos_transactions row of the RETURN. The
 * fragment is an EXISTS-NOT so it cannot fan rows out, and it needs no extra
 * join in the caller: the status is read straight off the sale.
 *
 * The statuses are the same set every sales report uses to drop a voided sale
 * (`Voided` is what the void endpoints write; `Void`/`Cancelled` are tolerated
 * spellings). `Returned` is deliberately NOT in it: a return's own sale is
 * not "returned away" for this purpose, and nothing writes that status anyway.
 */
export const VOIDED_SALE_STATUSES_SQL = `'Void', 'Voided', 'Cancelled'`;

export function returnOnLiveSaleSql(returnAlias = 'pt'): string {
  return `AND NOT EXISTS (
            SELECT 1 FROM sales_transactions vs
             WHERE vs.id = ${returnAlias}.sale_id
               AND vs.status IN (${VOIDED_SALE_STATUSES_SQL})
          )`;
}
