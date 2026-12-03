'use client';

import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Loader2, RotateCcw, Save, Upload } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { useAppLogoSrc } from '@/hooks/use-app-logo';
import { getApiUrl } from '@/lib/api-config';
import { LOGO_SIZE, appLogoPath, fitWithin, setAppLogoVersion, syncDesktopLogo } from '@/lib/app-logo';

/** Redraws any image the browser can open as a square, transparent PNG. */
async function toLogoDataUrl(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const image = new window.Image();
    image.src = url;
    await image.decode();
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('The image has no size.');
    const canvas = document.createElement('canvas');
    canvas.width = LOGO_SIZE;
    canvas.height = LOGO_SIZE;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser cannot process images.');
    const box = fitWithin(image.naturalWidth, image.naturalHeight, LOGO_SIZE);
    context.drawImage(image, box.x, box.y, box.width, box.height);
    return canvas.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** The logo half of the System Name & Logo card. */
export function AppLogoSetting() {
  const { toast } = useToast();
  const customSrc = useAppLogoSrc();
  const inputRef = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const pick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // picking the same file again must fire
    if (!file) return;
    try {
      setPicked(await toLogoDataUrl(file));
    } catch {
      toast({ title: 'Cannot use that file', description: 'Choose a PNG, JPG or SVG image.', variant: 'destructive' });
    }
  };

  const save = async (logo: string | null) => {
    setSaving(true);
    try {
      const res = await fetch(getApiUrl('/app-logo'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ logo }),
      });
      const result = await res.json();
      if (!result.success) throw new Error(result.error);
      const version = setAppLogoVersion(result.version);
      syncDesktopLogo(version ? getApiUrl(appLogoPath(version)) : null, version).catch(() => {});
      setPicked(null);
      toast({ title: logo ? 'Logo saved' : 'Original logo restored' });
    } catch (e: any) {
      toast({ title: 'Save failed', description: e?.message || 'Could not change the logo.', variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3 border-t pt-4">
      <Label>Logo</Label>
      <div className="flex items-center gap-4">
        <div className="flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-lg border-2 border-dashed bg-muted">
          {/* eslint-disable-next-line @next/next/no-img-element -- a data URL preview */}
          <img src={picked ?? customSrc ?? '/verdix_logo.png'} alt="System logo" className="h-full w-full object-contain p-2" />
        </div>
        <div className="space-y-2">
          <input ref={inputRef} type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" className="hidden" onChange={pick} />
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => inputRef.current?.click()} disabled={saving}>
              <Upload className="mr-2 h-4 w-4" />
              Choose image
            </Button>
            <Button onClick={() => save(picked)} disabled={saving || !picked}>
              {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
              Save logo
            </Button>
            <Button variant="outline" onClick={() => save(null)} disabled={saving || (!customSrc && !picked)}>
              <RotateCcw className="mr-2 h-4 w-4" />
              Original logo
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            A square image works best; wider or taller ones are centred without stretching.
            Shown in the sidebar, login screens, browser tab and desktop window.
          </p>
        </div>
      </div>
    </div>
  );
}
