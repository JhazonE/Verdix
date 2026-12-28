import { z } from 'zod';

export const transactionReferenceSchema = z.object({
  salesOrder: z.string().optional(),
  purchaseOrder: z.string().optional(),
  salesDelivery: z.string().optional(),
  paymentToSupplier: z.string().optional(),
  salesInvoice: z.string().optional(),
  customerPayment: z.string().optional(),
  deliveryReceipt: z.string().optional(),
  stockAdjustment: z.string().optional(),
  salesHold: z.string().optional(),
});

export type TransactionReferenceFormValues = z.infer<typeof transactionReferenceSchema>;

/**
 * Only the fields that differ from what the server returned when the dialog
 * opened. Sales keep advancing these counters while the dialog is open, so
 * sending an untouched field back would rewind it and reissue used numbers.
 */
export function changedReferences(
  values: TransactionReferenceFormValues,
  loaded: Partial<Record<keyof TransactionReferenceFormValues, string | null>>,
): TransactionReferenceFormValues {
  const changed: TransactionReferenceFormValues = {};
  for (const key of Object.keys(transactionReferenceSchema.shape) as Array<keyof TransactionReferenceFormValues>) {
    if ((values[key] ?? '') !== (loaded[key] ?? '')) changed[key] = values[key] ?? '';
  }
  return changed;
}

export type LastReferences = Partial<Record<keyof TransactionReferenceFormValues, string | null>>;

export const REFERENCE_FIELDS: {
  name: keyof TransactionReferenceFormValues;
  label: string;
  /** Set when the number cannot be changed here; says why. */
  readOnlyNote?: string;
}[] = [
  { name: 'salesOrder',        label: 'Sales Order' },
  { name: 'purchaseOrder',     label: 'Purchase Order' },
  { name: 'salesDelivery',     label: 'Sales Delivery', readOnlyNote: 'Not numbered by the system.' },
  { name: 'paymentToSupplier', label: 'Payment To Supplier', readOnlyNote: 'Typed on each payment.' },
  { name: 'salesInvoice',      label: 'Sales Invoice' },
  { name: 'customerPayment',   label: 'Customer Payment', readOnlyNote: 'Automatic: follows the last payment.' },
  { name: 'deliveryReceipt',   label: 'Delivery Receipt', readOnlyNote: 'Not numbered by the system.' },
  { name: 'stockAdjustment',   label: 'Stock Adjustment', readOnlyNote: 'Automatic: restarts each day.' },
  { name: 'salesHold',         label: 'Sales Hold', readOnlyNote: 'Not numbered by the system.' },
];
