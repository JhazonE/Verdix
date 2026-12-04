'use client';

import { useEffect, useState } from 'react';
import { Wifi, WifiOff } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { getApiUrl } from '@/lib/api-config';
import { cn } from '@/lib/utils';

const POLL_MS = 15_000;
const TIMEOUT_MS = 8_000;

async function canReachServer(): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(getApiUrl('/system/status'), { cache: 'no-store', signal: controller.signal });
    return response.ok && (await response.json()).online === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Online/Offline indicator: whether this screen can reach the POS server and
 * the server its database, which is what saving a sale needs. Not the public
 * internet: a local install sells without it.
 *
 * Pass `refreshKey` to re-check after the connection settings change.
 */
export function ConnectionStatus({ className, refreshKey }: { className?: string; refreshKey?: unknown }) {
  const [online, setOnline] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    let latest = 0;
    const check = async () => {
      const mine = ++latest;
      const result = await canReachServer();
      // A slow older check must not overwrite a newer answer.
      if (!cancelled && mine === latest) setOnline(result);
    };
    void check();
    const interval = setInterval(check, POLL_MS);
    // The browser noticing a network change is a reason to look now.
    window.addEventListener('online', check);
    window.addEventListener('offline', check);
    return () => {
      cancelled = true;
      clearInterval(interval);
      window.removeEventListener('online', check);
      window.removeEventListener('offline', check);
    };
  }, [refreshKey]);

  if (online === null) return null;

  const Icon = online ? Wifi : WifiOff;

  return (
    <Badge
      variant="outline"
      data-testid="connection-status"
      title={online ? 'Connected to the POS server and database' : 'Cannot reach the POS server or its database'}
      className={cn(
        'gap-1.5 text-xs font-semibold',
        online
          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
          : 'border-rose-500/50 bg-rose-500/15 text-rose-700 dark:text-rose-300',
        className,
      )}
    >
      <Icon className="h-3.5 w-3.5" />
      {online ? 'Online' : 'Offline'}
    </Badge>
  );
}
