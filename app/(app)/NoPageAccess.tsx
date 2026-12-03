'use client';

import { Lock } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { clearSession } from '@/lib/idle-session';

/**
 * Shown on a page the user may not view when there is no back-office page to
 * send them to instead. POS is offered as a button rather than an automatic
 * redirect: with browser POS switched off, its "Back to Dashboard" button would
 * otherwise bounce the user straight back with no way to sign out.
 */
export function NoPageAccess({ canUsePos }: { canUsePos: boolean }) {
  const router = useRouter();

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
      <Lock className="h-10 w-10 text-muted-foreground" />
      <h1 className="text-2xl font-bold tracking-tight">No Page Access</h1>
      <p className="max-w-md text-muted-foreground">
        Your account does not have permission to view this page. Ask an
        administrator if you need it.
      </p>
      <div className="flex gap-2">
        {canUsePos && <Button onClick={() => router.push('/pos')}>Open Point of Sale</Button>}
        <Button
          variant="outline"
          onClick={() => { clearSession(); window.location.href = '/login'; }}
        >
          Log out
        </Button>
      </div>
    </div>
  );
}
