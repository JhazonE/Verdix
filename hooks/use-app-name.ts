'use client';

import { useSyncExternalStore } from 'react';
import { DEFAULT_APP_NAME, getAppName, subscribeAppName } from '@/lib/app-name';

/** The system's current name. Renders the default on the server, so hydration matches. */
export function useAppName(): string {
  return useSyncExternalStore(subscribeAppName, getAppName, () => DEFAULT_APP_NAME);
}
