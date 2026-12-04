'use client';

import { useEffect, useState } from 'react';
import { getApiUrl } from '@/lib/api-config';
import { POS_SETTINGS_SAVED_EVENT, POS_SETTINGS_VERSION_KEY, isIdleLogoutOn } from '@/lib/idle-session';

/** Past this, stop waiting and keep the timeout on. */
const FETCH_TIMEOUT_MS = 10_000;

/**
 * Whether the store has the back-office idle sign-out turned on. `null` until
 * the setting has been read: acting on a guess could sign out a user of a store
 * that turned it off.
 *
 * Re-read after a save in this tab or another tab of this machine. Other
 * machines pick the change up on their next page load.
 */
export function useIdleLogoutSetting(active: boolean): boolean | null {
  const [isOn, setIsOn] = useState<boolean | null>(null);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;

    const load = async () => {
      try {
        const res = await fetch(getApiUrl('/pos-settings'), {
          cache: 'no-store',
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        const result = await res.json();
        if (!res.ok || !result.success) throw new Error();
        if (!cancelled) setIsOn(isIdleLogoutOn(result.data?.enableIdleLogout));
      } catch {
        // Unreadable: keep what we knew, else fail safe with the timeout on.
        if (!cancelled) setIsOn(previous => previous ?? true);
      }
    };

    const onStorage = (e: StorageEvent) => { if (e.key === POS_SETTINGS_VERSION_KEY) void load(); };
    const onSaved = () => { void load(); };

    void load();
    window.addEventListener('storage', onStorage);
    window.addEventListener(POS_SETTINGS_SAVED_EVENT, onSaved);
    return () => {
      cancelled = true;
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(POS_SETTINGS_SAVED_EVENT, onSaved);
    };
  }, [active]);

  return isOn;
}
