'use client';

import { useAppName } from '@/hooks/use-app-name';
import { cn } from '@/lib/utils';

/** The software's name and version, which BIR wants on the log-in and home screens. */
export function SoftwareVersion({ className }: { className?: string }) {
  const name = useAppName();
  const version = process.env.NEXT_PUBLIC_APP_VERSION;
  return (
    <span data-testid="software-version" className={cn('truncate', className)}>
      {version ? `${name} v${version}` : name}
    </span>
  );
}
