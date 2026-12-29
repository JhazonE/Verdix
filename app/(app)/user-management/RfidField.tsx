'use client';

import type { UseFormReturn } from 'react-hook-form';
import { Button } from '@/components/ui/button';
import { FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';

type Props = {
  /** A user form with an `rfidCode` field, and `removeRfid` when editing. */
  form: UseFormReturn<any>;
  /** Last digits of the card already registered, when editing. */
  registeredLast4?: string | null;
};

export function RfidField({ form, registeredLast4 }: Props) {
  const removing = !!form.watch('removeRfid');

  const description = !registeredLast4
    ? 'Click here, then tap the card on the reader. Used to authorize protected POS buttons.'
    : removing
      ? 'The registered card will be removed when you save.'
      : `Registered card ends in ${registeredLast4}. Leave blank to keep it, or tap a new card to replace it.`;

  return (
    <FormField
      control={form.control}
      name="rfidCode"
      render={({ field }) => (
        <FormItem>
          <FormLabel>RFID Number (optional)</FormLabel>
          <div className="flex gap-2">
            <FormControl>
              <Input
                {...field}
                value={field.value ?? ''}
                autoComplete="off"
                disabled={removing}
                placeholder={registeredLast4 ? `•••• ${registeredLast4}` : 'Tap card or type number'}
                // The reader ends every tap with Enter, which must not save the form.
                onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }}
              />
            </FormControl>
            {registeredLast4 && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  form.setValue('rfidCode', '');
                  form.setValue('removeRfid', !removing, { shouldDirty: true });
                }}
              >
                {removing ? 'Undo' : 'Remove card'}
              </Button>
            )}
          </div>
          <FormDescription>{description}</FormDescription>
          <FormMessage />
        </FormItem>
      )}
    />
  );
}
