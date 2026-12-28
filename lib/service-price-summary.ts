/**
 * What one sale of a service earns, for the hint beside its price on the
 * product form. Null until there is a price to talk about.
 *
 * A blank cost is not an error (a pure-margin service is real), but reports
 * will then count the whole price as profit, so it is called out.
 */
export function servicePriceSummary(
  price: unknown,
  cost: unknown,
): { profit: number; warning: string | null } | null {
  const p = Number(price);
  if (!Number.isFinite(p) || p <= 0) return null;
  const hasCost = cost !== undefined && cost !== null && cost !== '';
  const c = hasCost ? Number(cost) || 0 : 0;
  const profit = Math.round((p - c) * 100) / 100;
  if (!hasCost) return { profit, warning: 'No cost entered: reports will count the full price as profit.' };
  if (profit === 0) return { profit, warning: 'Price equals cost: this service will show no profit.' };
  if (profit < 0) return { profit, warning: 'Price is below cost: every sale is a loss.' };
  return { profit, warning: null };
}
