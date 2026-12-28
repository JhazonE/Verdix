'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { isReadingSaveOnly } from '@/lib/pos/cash-count-settings';
import { Button } from '@/components/ui/button';
import { ZReadingDialog } from '../z-reading-report/ZReadingDialog';
import { useZReadingPage } from './use-z-reading-page';

/**
 * Direct address of the Z-reading. It opens the same dialog the POS uses, for
 * the terminal this machine is bound to, so both file an identical reading.
 */
export default function ZReadingPage() {
  const router = useRouter();
  const { status, terminal, settings } = useZReadingPage();

  if (status === 'loading') {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (status !== 'ready' || !terminal) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4 p-6 text-center">
        <p className="max-w-md text-muted-foreground">
          {status === 'no-terminal'
            ? 'This machine has no POS terminal assigned, so a Z-reading cannot be filed from here. Open the POS and choose this machine’s terminal first.'
            : 'The Z-reading page could not load. Check the connection and try again.'}
        </p>
        <Button asChild><Link href="/pos">Open POS</Link></Button>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <ZReadingDialog
        isOpen
        onOpenChange={(open) => { if (!open) router.push('/pos'); }}
        terminalId={terminal.id}
        terminalName={terminal.name}
        printMode={settings?.printMode || 'browser'}
        // This address is reachable outside the POS screen, so it always asks.
        requireAuth
        saveOnly={isReadingSaveOnly(settings?.readingSaveOnly)}
        authCredentials={settings?.enableZReadingAuth
          ? { username: settings.zReadingAuthUsername, password: settings.zReadingAuthPassword }
          : null}
      />
    </div>
  );
}
