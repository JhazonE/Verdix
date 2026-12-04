import React from 'react';
import { supplierFooterRows } from '@/lib/supplier-footer';

/** On-screen and browser-print form of the supplier accreditation block. */
export function SupplierFooter({ settings }: { settings: unknown }) {
  const rows = supplierFooterRows(settings);
  if (rows.length === 0) return null;
  return (
    <div style={{ marginTop: '6px', textAlign: 'center', fontSize: '9px', lineHeight: 1.3, wordBreak: 'break-word' }}>
      {rows.map(([label, value]) => (
        <div key={label}>{label}: {value}</div>
      ))}
    </div>
  );
}
