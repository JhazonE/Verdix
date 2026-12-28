'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Sale } from '@/lib/types';
import { getApiUrl } from '@/lib/api-config';
import { buildRecentSalesQuery } from './build-recent-sales-query';
import { appendPage, refreshFirstPage, type SalesPages } from './sales-pages';

type Options = {
  /** The list is on screen; nothing is fetched otherwise. */
  enabled: boolean;
  searchText: string;
  dateFrom: string;
  dateTo: string;
  /** Re-fetch the first page this often, to pick up other terminals' sales. */
  pollMs?: number;
};

const EMPTY: SalesPages<Sale> = { sales: [], nextCursor: null };

/** The searchable, newest-first sales list shared by Recent Sales, Void and Merchandise Credit. */
export function useSalesList({ enabled, searchText, dateFrom, dateTo, pollMs }: Options) {
  const [pages, setPages] = useState<SalesPages<Sale>>(EMPTY);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  // Bumped whenever the filters change or the list closes, so an answer to an
  // older question is dropped instead of overwriting the current list.
  const generation = useRef(0);
  const loadingMore = useRef(false);

  const fetchPage = useCallback(async (cursor?: string): Promise<SalesPages<Sale>> => {
    const qs = buildRecentSalesQuery({ query: searchText, dateFrom, dateTo, cursor });
    const response = await fetch(getApiUrl(`/pos/recent-sales${qs}`), { cache: 'no-store' });
    const result = await response.json();
    if (!result.success) throw new Error(result.error || 'Failed to fetch sales');
    return { sales: result.data || [], nextCursor: result.nextCursor ?? null };
  }, [searchText, dateFrom, dateTo]);

  useEffect(() => {
    if (!enabled) {
      // Nothing stale may show, or be picked, when the list next opens.
      setPages(EMPTY);
      setIsLoading(true);
      return;
    }
    const mine = ++generation.current;
    const current = () => generation.current === mine;
    let poll: ReturnType<typeof setTimeout> | undefined;

    setIsLoading(true);
    setLoadFailed(false);
    setIsLoadingMore(false);
    loadingMore.current = false;

    const load = async (isFirst: boolean) => {
      try {
        const first = await fetchPage();
        if (!current()) return;
        setPages((prev) => (isFirst ? first : refreshFirstPage(prev, first)));
        setLoadFailed(false);
      } catch (error) {
        if (!current()) return;
        console.error('Error fetching recent sales:', error);
        if (isFirst) {
          setPages(EMPTY);
          setLoadFailed(true);
        }
      }
      setIsLoading(false);
      // Timed from the answer, so a slow server never has polls piling up.
      if (pollMs) poll = setTimeout(() => load(false), pollMs);
    };

    // Wait for typing to pause; a freshly opened list has nothing to wait for.
    const start = setTimeout(() => load(true), searchText || dateFrom || dateTo ? 300 : 0);
    return () => {
      generation.current++;
      clearTimeout(start);
      clearTimeout(poll);
    };
  }, [enabled, fetchPage, pollMs, searchText, dateFrom, dateTo]);

  const { nextCursor } = pages;
  const loadMore = useCallback(async () => {
    if (!nextCursor || loadingMore.current) return;
    const mine = generation.current;
    loadingMore.current = true;
    setIsLoadingMore(true);
    setLoadFailed(false);
    try {
      const page = await fetchPage(nextCursor);
      // Unless a refresh has since moved the end of the list; then the row asks again.
      if (generation.current === mine) setPages((prev) => (prev.nextCursor === nextCursor ? appendPage(prev, page) : prev));
    } catch (error) {
      console.error('Error fetching more sales:', error);
      if (generation.current === mine) setLoadFailed(true);
    } finally {
      if (generation.current === mine) {
        loadingMore.current = false;
        setIsLoadingMore(false);
      }
    }
  }, [nextCursor, fetchPage]);

  return { sales: pages.sales, hasMore: nextCursor !== null, isLoading, isLoadingMore, loadFailed, loadMore };
}
