export interface SalesPages<T> {
  sales: T[];
  /** Where the next page starts; null when everything is loaded. */
  nextCursor: string | null;
}

/** Adds the next page, skipping sales already in the list. */
export function appendPage<T extends { id: string }>(current: SalesPages<T>, page: SalesPages<T>): SalesPages<T> {
  const have = new Set(current.sales.map((s) => s.id));
  return { sales: [...current.sales, ...page.sales.filter((s) => !have.has(s.id))], nextCursor: page.nextCursor };
}

/**
 * Puts a re-fetched first page on top of the list while keeping the older pages
 * already scrolled to. The page replaces everything down to its last sale, so
 * new sales appear and voided ones drop out. If its last sale is not in the
 * list, too much has changed to know what lies between: start over from it.
 */
export function refreshFirstPage<T extends { id: string }>(current: SalesPages<T>, first: SalesPages<T>): SalesPages<T> {
  if (!first.nextCursor) return first;
  const lastId = first.sales[first.sales.length - 1]?.id;
  const at = current.sales.findIndex((s) => s.id === lastId);
  if (at === -1) return first;
  const older = current.sales.slice(at + 1);
  if (older.length === 0) return first;
  return { sales: [...first.sales, ...older], nextCursor: current.nextCursor };
}
