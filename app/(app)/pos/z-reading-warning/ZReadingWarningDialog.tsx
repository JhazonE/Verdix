'use client';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import type { ZReadingWarningDialogProps } from './z-reading-warning-types';

export function ZReadingWarningDialog({
  open,
  onOpenChange,
  onConfirm,
  saveOnly = false,
}: ZReadingWarningDialogProps) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Generate Z-Reading?</AlertDialogTitle>
          <AlertDialogDescription>
            This will close out the current business day for this terminal. No further sales can be made here until a new shift is started. {saveOnly ? 'The reading will be saved without a preview or print. ' : ''}Continue?
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>Continue</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
