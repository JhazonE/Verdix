'use client';

import { useSyncExternalStore } from 'react';
import { getApiUrl } from '@/lib/api-config';
import { appLogoPath, getAppLogoVersion, subscribeAppLogo } from '@/lib/app-logo';

/** URL of the custom system logo, or null while the original logo applies. */
export function useAppLogoSrc(): string | null {
  const version = useSyncExternalStore(subscribeAppLogo, getAppLogoVersion, () => null);
  return version ? getApiUrl(appLogoPath(version)) : null;
}
