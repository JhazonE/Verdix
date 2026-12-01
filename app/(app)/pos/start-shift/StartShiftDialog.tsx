'use client';

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useStartShift, type StartShiftMode } from './use-start-shift';
import { billDenominations, coinDenominations } from './start-shift-utils';
import type { StartShiftDialogProps } from './start-shift-types';

const DenominationInput = ({
  denom,
  value,
  onChange
}: {
  denom: { value: number, label: string },
  value: number | undefined,
  onChange: (value: number, count: string) => void
}) => (
  <div className="grid grid-cols-3 items-center gap-4">
    <Label htmlFor={`denom-${denom.value}`} className="text-right">
      {denom.label}
    </Label>
    <span className="text-center text-muted-foreground">x</span>
    <Input
      id={`denom-${denom.value}`}
      type="number"
      placeholder="0"
      value={value || ''}
      onChange={(e) => onChange(denom.value, e.target.value)}
      className="col-span-1"
    />
  </div>
);

export function StartShiftDialog({ isOpen, onShiftStart, onCancel }: StartShiftDialogProps) {
  const {
    mode, setMode,
    counts, exactAmount, totalCash,
    handleCountChange, handleExactAmountChange, handleStartShift,
  } = useStartShift({
    isOpen,
    onShiftStart,
  });

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) onCancel(); }}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Start New Shift</DialogTitle>
          <DialogDescription>
            Count your starting cash by denomination, or type the exact amount.
          </DialogDescription>
        </DialogHeader>

        <Tabs value={mode} onValueChange={(v) => setMode(v as StartShiftMode)}>
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="denominations">Denominations</TabsTrigger>
            <TabsTrigger value="exact">Exact Amount</TabsTrigger>
          </TabsList>
        </Tabs>

        {mode === 'exact' ? (
          <div className="h-80 flex flex-col justify-center gap-3 px-2">
            <Label htmlFor="start-shift-exact-amount" className="text-base">
              Starting Cash (Opening Fund)
            </Label>
            <div className="relative">
              <span className="absolute left-4 top-1/2 -translate-y-1/2 text-2xl text-muted-foreground">₱</span>
              <Input
                id="start-shift-exact-amount"
                type="text"
                inputMode="decimal"
                autoFocus
                autoComplete="off"
                placeholder="0.00"
                value={exactAmount}
                onChange={(e) => handleExactAmountChange(e.target.value)}
                className="h-16 pl-10 text-3xl font-semibold text-right"
              />
            </div>
            <p className="text-sm text-muted-foreground">
              Press Enter or click Start Shift when done.
            </p>
          </div>
        ) : (
        <ScrollArea className="h-80 pr-6">
          <div className="py-4 grid grid-cols-2 gap-x-8 gap-y-4">
            <div className="space-y-4">
              <h3 className="font-medium text-center">Bills</h3>
              {billDenominations.map(denom => (
                <DenominationInput 
                  key={denom.value} 
                  denom={denom} 
                  value={counts[denom.value]}
                  onChange={handleCountChange}
                />
              ))}
            </div>
            <div className="space-y-4">
               <h3 className="font-medium text-center">Coins</h3>
              {coinDenominations.map(denom => (
                <DenominationInput 
                  key={denom.value} 
                  denom={denom} 
                  value={counts[denom.value]}
                  onChange={handleCountChange}
                />
              ))}
            </div>
          </div>
        </ScrollArea>
        )}
        <Separator />
        <div className="flex justify-between items-center pt-4">
            <span className="text-lg font-medium">Total Starting Cash:</span>
            <span className="text-2xl font-bold text-primary">₱{totalCash.toFixed(2)}</span>
        </div>
        <DialogFooter className="flex flex-col gap-2">
          <Button
            type="button"
            onClick={handleStartShift}
            className="w-full py-6 h-auto text-lg"
          >
            Start Shift {totalCash > 0 ? `(₱${totalCash.toFixed(2)})` : ''}
          </Button>
        </DialogFooter>

      </DialogContent>
    </Dialog>
  );
}
