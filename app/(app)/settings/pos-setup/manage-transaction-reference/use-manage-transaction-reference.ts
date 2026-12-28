'use client';

import { useState, useEffect, useRef } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useToast } from '@/hooks/use-toast';
import { getApiUrl } from '@/lib/api-config';
import {
  transactionReferenceSchema,
  changedReferences,
  type TransactionReferenceFormValues,
  type LastReferences,
} from './manage-transaction-reference-types';

const DEFAULTS: TransactionReferenceFormValues = {
  salesOrder: '', purchaseOrder: '', salesDelivery: '', paymentToSupplier: '',
  salesInvoice: '', customerPayment: '', deliveryReceipt: '', stockAdjustment: '',
  salesHold: '',
};

export function useManageTransactionReference(isOpen: boolean, onUpdated?: () => void) {
  const { toast } = useToast();
  const [isSaving, setIsSaving] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [lastReferences, setLastReferences] = useState<LastReferences | null>(null);

  // What the server held when the dialog opened; see changedReferences.
  const loadedRef = useRef<TransactionReferenceFormValues>(DEFAULTS);

  const form = useForm<TransactionReferenceFormValues>({
    resolver: zodResolver(transactionReferenceSchema),
    defaultValues: DEFAULTS,
  });

  const fetchReferences = async () => {
    setIsLoading(true);
    try {
      const res = await fetch(getApiUrl('/transaction-references'));
      const result = await res.json();
      if (!result.success) throw new Error(result.error);

      const loaded: TransactionReferenceFormValues = { ...DEFAULTS, ...result.data.next };
      setLastReferences(result.data.last);
      loadedRef.current = loaded;
      form.reset(loaded);
    } catch (e) {
      console.error('Error fetching references:', e);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => { if (isOpen) fetchReferences(); }, [isOpen]);

  const onSubmit = async (values: TransactionReferenceFormValues) => {
    setIsSaving(true);
    try {
      const res = await fetch(getApiUrl('/transaction-references'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(changedReferences(values, loadedRef.current)),
      });
      const result = await res.json();
      if (result.success) {
        toast({ title: 'References Updated', description: 'Transaction references have been updated successfully.' });
        onUpdated?.();
        return true;
      } else {
        toast({ variant: 'destructive', title: 'Error', description: result.error || 'Failed to update references.' });
        return false;
      }
    } catch {
      toast({ variant: 'destructive', title: 'Error', description: 'Failed to update transaction references. Please try again.' });
      return false;
    } finally {
      setIsSaving(false);
    }
  };

  return { form, isSaving, isLoading, lastReferences, onSubmit };
}
