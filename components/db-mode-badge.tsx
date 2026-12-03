'use client';

import { useEffect, useState } from 'react';
import { Cloud, HardDrive } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { getApiUrl } from '@/lib/api-config';
import type { DbMode } from '@/lib/db-mode';
import { cn } from '@/lib/utils';

/**
 * Tells the user on the login screen whether this install runs on a cloud
 * database or a local one. Renders nothing until the server answers: showing a
 * guess would be worse than showing nothing.
 *
 * Pass `refreshKey` to re-check after the connection settings change.
 */
export function DbModeBadge({ refreshKey }: { refreshKey?: unknown }) {
  const [mode, setMode] = useState<DbMode | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(getApiUrl('/system/db-mode'), { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((res) => {
        if (!cancelled) setMode(res?.mode === 'cloud' || res?.mode === 'local' ? res.mode : null);
      })
      .catch(() => {
        if (!cancelled) setMode(null);
      });
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  if (!mode) return null;

  const isCloud = mode === 'cloud';
  const Icon = isCloud ? Cloud : HardDrive;

  return (
    <Badge
      variant="outline"
      data-testid="db-mode-badge"
      title={isCloud ? 'Connected to a cloud database' : 'Connected to a local database'}
      className={cn(
        'gap-1.5 text-xs font-semibold',
        isCloud
          ? 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300'
          : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300',
      )}
    >
      <Icon className="h-3.5 w-3.5" />
      {isCloud ? 'Cloud-based' : 'Local'}
    </Badge>
  );
}
