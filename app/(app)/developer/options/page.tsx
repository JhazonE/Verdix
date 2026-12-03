'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { getApiUrl } from '@/lib/api-config';
import { TOGGLEABLE_PAGES, DEFAULT_HIDDEN_KEYS } from '@/lib/page-registry';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import { Percent, Save, ShieldAlert } from 'lucide-react';
import { PosModeCard } from './PosModeCard';
import { ColorThemeCard } from './ColorThemeCard';
import { AppNameCard } from './AppNameCard';

export default function DeveloperOptionsPage() {
  const router = useRouter();
  const { toast } = useToast();
  const [authorized, setAuthorized] = useState(false);
  const [disabled, setDisabled] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Admin gate: manage_settings is the permission that guards the Settings page.
  // (There is no 'super_admin' permission in this system — gating on it would lock
  // out every real user.)
  useEffect(() => {
    try {
      const session = JSON.parse(localStorage.getItem('mock-user-session') || '{}');
      if (session?.permissions?.includes('manage_settings')) {
        setAuthorized(true);
      } else {
        router.replace('/dashboard');
      }
    } catch {
      router.replace('/dashboard');
    }
  }, [router]);

  useEffect(() => {
    if (!authorized) return;
    fetch(getApiUrl('/developer/disabled-pages'))
      .then(res => res.json())
      .then(result => {
        if (result.success) setDisabled(new Set(result.disabled));
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [authorized]);

  const grouped = useMemo(() => {
    const map = new Map<string, typeof TOGGLEABLE_PAGES>();
    for (const p of TOGGLEABLE_PAGES) {
      const list = map.get(p.section) ?? [];
      list.push(p);
      map.set(p.section, list);
    }
    return [...map.entries()];
  }, []);

  const toggle = (key: string, enabled: boolean) => {
    setDisabled(prev => {
      const next = new Set(prev);
      if (enabled) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch(getApiUrl('/developer/disabled-pages'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ disabled: [...disabled] }),
      });
      const body = await res.json();
      if (!body.success) throw new Error();
      toast({ title: 'Saved', description: 'Page visibility updated. Reload to apply everywhere.' });
    } catch {
      toast({ title: 'Save failed', description: 'Could not update page visibility.', variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  if (!authorized) return null;

  return (
    <div className="flex-1 space-y-4 p-4 md:p-8 pt-6">
      <div>
        <h2 className="text-3xl font-bold tracking-tight flex items-center gap-2">
          <ShieldAlert className="h-7 w-7 text-primary" />
          Developer Options
        </h2>
      </div>

      <PosModeCard />

      <AppNameCard />

      <ColorThemeCard />

      <Card
        className="cursor-pointer hover:bg-accent transition-colors"
        onClick={() => router.push('/developer/tax-rates')}
      >
        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
          <CardTitle className="text-sm font-medium">Tax Rates</CardTitle>
          <Percent className="h-4 w-4 text-muted-foreground" />
        </CardHeader>
        <CardContent>
          <CardDescription className="mb-4">
            Manage system-wide tax rates
          </CardDescription>
          <div className="text-xs text-muted-foreground">
            VAT, Sales Tax, and other levies
          </div>
        </CardContent>
      </Card>

      <div className="flex items-end justify-between pt-2 gap-4">
        <div className="space-y-1">
          <h3 className="text-lg font-semibold">Page Visibility</h3>
          <p className="text-sm text-muted-foreground">
            Disabled pages are hidden from the sidebar and their URLs redirect to the dashboard.
            Pages marked <span className="font-medium">Hidden by default</span> start off on a new
            install — switch one on here and it stays on.
          </p>
        </div>
        <Button onClick={save} disabled={saving || loading}>
          <Save className="mr-2 h-4 w-4" />
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {grouped.map(([section, pages]) => (
          <Card key={section}>
            <CardHeader>
              <CardTitle>{section}</CardTitle>
              <CardDescription>{pages.length} pages</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {pages.map(p => {
                const enabled = !disabled.has(p.key);
                return (
                  <div key={p.key} className="flex items-center justify-between gap-4">
                    <div className="flex flex-col">
                      <span className="text-sm font-medium flex items-center gap-2">
                        {p.label}
                        {DEFAULT_HIDDEN_KEYS.includes(p.key) && (
                          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal uppercase tracking-wide text-muted-foreground">
                            Hidden by default
                          </span>
                        )}
                      </span>
                      <span className="text-xs text-muted-foreground font-mono">{p.href}</span>
                    </div>
                    <Switch
                      checked={enabled}
                      onCheckedChange={(v) => toggle(p.key, v)}
                      aria-label={p.label}
                    />
                  </div>
                );
              })}
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
