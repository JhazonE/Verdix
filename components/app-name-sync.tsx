'use client';

import { useEffect } from 'react';
import { getApiUrl } from '@/lib/api-config';
import {
  DEFAULT_DOCUMENT_TITLE,
  documentTitleFor,
  getCustomAppName,
  setAppName,
  subscribeAppName,
} from '@/lib/app-name';
import {
  appLogoPath,
  getAppLogoVersion,
  setAppLogoVersion,
  subscribeAppLogo,
  syncDesktopLogo,
} from '@/lib/app-logo';

// Same lazy cadence as ColorThemeSync: renames are rare.
const RECHECK_INTERVAL_MS = 2 * 60 * 1000;
const FOCUS_THROTTLE_MS = 15 * 1000;

function customLogoUrl(): string | null {
  const version = getAppLogoVersion();
  return version ? getApiUrl(appLogoPath(version)) : null;
}

/**
 * Keeps this machine's system name and logo in step with the database, and keeps
 * the tab (and desktop window) title and icon showing them. Mounted once in
 * ClientLayout.
 */
export function AppNameSync() {
  useEffect(() => {
    let cancelled = false;
    let lastFetch = 0;

    const load = () => {
      lastFetch = Date.now();
      fetch(getApiUrl('/app-name'), { cache: 'no-store' })
        .then(r => r.json())
        .then(result => {
          // On failure keep the cached name rather than snapping back.
          if (cancelled || !result?.success) return;
          setAppName(result.name);
          if (result.logoVersion !== undefined) {
            const version = setAppLogoVersion(result.logoVersion);
            syncDesktopLogo(customLogoUrl(), version).catch(() => {});
          }
        })
        .catch(() => {});
    };

    const loadIfStale = () => {
      if (Date.now() - lastFetch >= FOCUS_THROTTLE_MS) load();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') loadIfStale();
    };

    load();
    const timer = setInterval(load, RECHECK_INTERVAL_MS);
    window.addEventListener('focus', loadIfStale);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener('focus', loadIfStale);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  useEffect(() => {
    // Only the static default title, or one set here earlier, is replaced —
    // a page's own title (business name, board pages) is left alone. Next
    // re-applies the static title on navigation, hence the observer.
    let applied = DEFAULT_DOCUMENT_TITLE;
    const fixTitle = () => {
      const wanted = documentTitleFor(getCustomAppName());
      if (document.title !== wanted) {
        if (document.title !== DEFAULT_DOCUMENT_TITLE && document.title !== applied) return;
        document.title = wanted;
      }
      applied = wanted;
    };

    fixTitle();
    const observer = new MutationObserver(fixTitle);
    observer.observe(document.head, { subtree: true, childList: true, characterData: true });
    const unsubscribe = subscribeAppName(fixTitle);
    return () => {
      observer.disconnect();
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    // Point the page's icon links at the custom logo, remembering the originals.
    const fixIcons = () => {
      const url = customLogoUrl();
      document.head
        .querySelectorAll<HTMLLinkElement>('link[rel~="icon"], link[rel="apple-touch-icon"]')
        .forEach(link => {
          const original = link.dataset.originalHref;
          if (url) {
            if (original === undefined) link.dataset.originalHref = link.getAttribute('href') ?? '';
            if (link.getAttribute('href') !== url) link.setAttribute('href', url);
          } else if (original !== undefined) {
            link.setAttribute('href', original);
            delete link.dataset.originalHref;
          }
        });
    };

    fixIcons();
    const observer = new MutationObserver(fixIcons);
    observer.observe(document.head, { childList: true });
    const unsubscribe = subscribeAppLogo(fixIcons);
    return () => {
      observer.disconnect();
      unsubscribe();
    };
  }, []);

  return null;
}
