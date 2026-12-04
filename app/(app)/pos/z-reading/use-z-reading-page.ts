'use client';

import { useEffect, useState } from 'react';
import { getApiUrl } from '@/lib/api-config';
import { resolveTerminalIdentity } from '@/lib/pos/resolve-terminal-identity';

type Status = 'loading' | 'ready' | 'no-terminal' | 'error';

/** Which terminal this machine files as, and the POS settings the dialog needs. */
export function useZReadingPage() {
  const [status, setStatus] = useState<Status>('loading');
  const [terminal, setTerminal] = useState<{ id: string; name: string } | null>(null);
  const [settings, setSettings] = useState<any>(null);

  useEffect(() => {
    const load = async () => {
      try {
        const [terminalsRes, settingsRes] = await Promise.all([
          fetch(getApiUrl('/pos-terminals?activeOnly=true')),
          fetch(getApiUrl('/pos-settings')),
        ]);
        if (!terminalsRes.ok || !settingsRes.ok) throw new Error('API error');
        const terminals = await terminalsRes.json();
        const posSettings = await settingsRes.json();
        if (!terminals.success || !posSettings.success) throw new Error('API error');
        setSettings(posSettings.data);

        const identity = resolveTerminalIdentity({
          terminals: terminals.data,
          clientIp: terminals.clientIp,
          storedId: localStorage.getItem('pos_terminal_id'),
        });
        if (!identity.terminalId) {
          setStatus('no-terminal');
          return;
        }
        setTerminal({
          id: identity.terminalId,
          name: identity.terminal?.terminalDescription || identity.terminal?.name || identity.terminalId,
        });
        setStatus('ready');
      } catch (error) {
        console.error('[Z-Reading page] failed to load:', error);
        setStatus('error');
      }
    };
    load();
  }, []);

  return { status, terminal, settings };
}
