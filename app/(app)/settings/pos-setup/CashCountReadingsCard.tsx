'use client';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Calculator } from 'lucide-react';
import { isReadingSaveOnly, isShiftSettlementOn } from '@/lib/pos/cash-count-settings';
import type { PosSettings } from './pos-setup-types';

type SetFn = <K extends keyof PosSettings>(key: K, value: PosSettings[K]) => void;

interface Props { settings: PosSettings; set: SetFn; }

export function CashCountReadingsCard({ settings, set }: Props) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Calculator className="h-5 w-5" />Cash Count &amp; Readings</CardTitle>
        <CardDescription>What the cashier sees when ending a shift</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-0.5">
            <Label htmlFor="enableShiftSettlement">Show Shift Settlement</Label>
            <p className="text-sm text-muted-foreground">
              Show expected cash, sales totals and shortage/overage during cash count. When off, the cashier only sees the cash denominations; the difference is still recorded.
            </p>
          </div>
          <Switch id="enableShiftSettlement" checked={isShiftSettlementOn(settings.enableShiftSettlement)} onCheckedChange={v => set('enableShiftSettlement', v)} />
        </div>
        <div className="flex items-center justify-between gap-4 pt-4 border-t">
          <div className="space-y-0.5">
            <Label htmlFor="readingSaveOnly">Save Readings Only</Label>
            <p className="text-sm text-muted-foreground">
              X, Z and Overall readings on the POS are saved without a preview or print. View and print them from the Sales menu in the back office.
            </p>
          </div>
          <Switch id="readingSaveOnly" checked={isReadingSaveOnly(settings.readingSaveOnly)} onCheckedChange={v => set('readingSaveOnly', v)} />
        </div>
      </CardContent>
    </Card>
  );
}
