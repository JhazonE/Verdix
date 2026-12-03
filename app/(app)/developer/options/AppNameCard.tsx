'use client';

import { useEffect, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Loader2, RotateCcw, Save, Type } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { getApiUrl } from '@/lib/api-config';
import {
  APP_NAME_MAX_LENGTH,
  DEFAULT_APP_NAME,
  normalizeAppName,
  setAppName,
  withPosSuffix,
} from '@/lib/app-name';
import { AppLogoSetting } from './AppLogoSetting';

/**
 * Renames the system itself (sidebar, POS login, tab/window title, activation
 * screen, printouts). Saved through /api/app-name onto the shared pos_settings
 * row. The store's business name is a separate setting in POS Setup.
 */
export function AppNameCard() {
  const { toast } = useToast();
  const [value, setValue] = useState('');
  const [saved, setSaved] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch(getApiUrl('/app-name'), { cache: 'no-store' })
      .then(r => r.json())
      .then(result => {
        if (!result.success) return;
        setSaved(result.name);
        setValue(result.name ?? '');
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const save = async (next: string | null) => {
    setSaving(true);
    try {
      const res = await fetch(getApiUrl('/app-name'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: next }),
      });
      const result = await res.json();
      if (!result.success) throw new Error(result.error);
      const name = setAppName(result.name);
      setSaved(name);
      setValue(name ?? '');
      toast({ title: 'System name saved', description: `Now showing as ${name ?? DEFAULT_APP_NAME}.` });
    } catch (e: any) {
      toast({ title: 'Save failed', description: e?.message || 'Could not change the system name.', variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const draft = normalizeAppName(value);
  const preview = draft ?? DEFAULT_APP_NAME;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Type className="h-5 w-5" />System Name &amp; Logo</CardTitle>
        <CardDescription>
          The POS system&apos;s own name and logo. The store&apos;s business name and business logo are set separately
          in POS Setup.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-2">
          <Label htmlFor="appName">Name</Label>
          <Input
            id="appName"
            value={value}
            maxLength={APP_NAME_MAX_LENGTH}
            disabled={loading || saving}
            placeholder={DEFAULT_APP_NAME}
            onChange={e => setValue(e.target.value)}
            className="max-w-sm"
          />
          <p className="text-xs text-muted-foreground">
            POS screens will read <span className="font-semibold">{withPosSuffix(preview).toUpperCase()}</span>.
            Leave empty for the original name. The installer and desktop shortcut keep their names.
          </p>
        </div>
        <div className="flex gap-2">
          <Button onClick={() => save(draft)} disabled={loading || saving || draft === saved}>
            {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
            Save
          </Button>
          <Button variant="outline" onClick={() => save(null)} disabled={loading || saving || saved === null}>
            <RotateCcw className="mr-2 h-4 w-4" />
            Reset to {DEFAULT_APP_NAME}
          </Button>
        </div>
        <AppLogoSetting />
      </CardContent>
    </Card>
  );
}
