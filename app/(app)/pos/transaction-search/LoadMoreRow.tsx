'use client';

import { useEffect, useRef } from 'react';
import { Loader2 } from 'lucide-react';

interface LoadMoreRowProps {
  hasMore: boolean;
  isLoadingMore: boolean;
  loadFailed: boolean;
  onLoadMore: () => void;
}

/** Last row of a paged list: loads the next page as it is scrolled into view, or on click. */
export function LoadMoreRow({ hasMore, isLoadingMore, loadFailed, onLoadMore }: LoadMoreRowProps) {
  const ref = useRef<HTMLButtonElement>(null);
  // After a failure only a click retries, or a dead server would be hammered.
  const auto = hasMore && !isLoadingMore && !loadFailed;

  useEffect(() => {
    if (!auto || !ref.current) return;
    const observer = new IntersectionObserver(
      (entries) => { if (entries.some((e) => e.isIntersecting)) onLoadMore(); },
      { root: ref.current.closest('[data-radix-scroll-area-viewport]'), rootMargin: '200px' }
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [auto, onLoadMore]);

  if (!hasMore) return null;
  return (
    <button
      ref={ref}
      type="button"
      onClick={onLoadMore}
      disabled={isLoadingMore}
      className="flex w-full items-center justify-center gap-2 p-3 text-xs text-muted-foreground hover:bg-muted/50"
    >
      {isLoadingMore ? (
        <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading more…</>
      ) : loadFailed ? 'Could not load more. Tap to retry.' : 'Load more'}
    </button>
  );
}
