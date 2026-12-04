'use client';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SUPPLIER_FIELDS, type SupplierFieldKey } from '@/lib/supplier-footer';
import type { PosSettings } from './pos-setup-types';

type SetFn = <K extends keyof PosSettings>(key: K, value: PosSettings[K]) => void;

const INPUT_LABELS: Record<SupplierFieldKey, string> = {
  supplierName: 'Supplier Name',
  supplierAddress: 'Supplier Address',
  supplierTin: 'Supplier TIN',
  supplierAccreditationNo: 'Accreditation No.',
  supplierAccreditationDate: 'Date Issued',
  supplierAccreditationValidUntil: 'Valid Until (optional)',
};

const DATE_FIELDS: SupplierFieldKey[] = ['supplierAccreditationDate', 'supplierAccreditationValidUntil'];

/** The software supplier's accreditation block printed at the foot of slips. */
export function SupplierAccreditationFields({ settings, set }: { settings: PosSettings; set: SetFn }) {
  return (
    <div className="space-y-3 pt-4 border-t border-blue-100 dark:border-blue-500/20">
      <div className="space-y-0.5">
        <p className="text-sm font-semibold text-blue-900 dark:text-blue-200">Software Supplier Accreditation (Receipt Footer)</p>
        <p className="text-xs text-blue-700/70 dark:text-blue-300/70">
          Printed at the bottom of invoices, readings and slips. Nothing prints until at least one field is filled.
        </p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {SUPPLIER_FIELDS.map((field) => (
          <div key={field.key} className="space-y-1">
            <Label htmlFor={field.key} className="text-xs">{INPUT_LABELS[field.key]}</Label>
            <Input
              id={field.key}
              type={DATE_FIELDS.includes(field.key) ? 'date' : 'text'}
              maxLength={field.maxLength}
              value={settings[field.key] ?? ''}
              onChange={(e) => set(field.key, e.target.value)}
              className="bg-white dark:bg-blue-500/10 dark:border-blue-500/30"
            />
          </div>
        ))}
      </div>
    </div>
  );
}
