import React from 'react';
import { supplierFooterRows } from '@/lib/supplier-footer';

/** On-screen and browser-print form of the supplier accreditation block. */
export function SupplierFooter({ settings, inline = false }: { settings: unknown; inline?: boolean }) {
  const rows = supplierFooterRows(settings);
  if (rows.length === 0) return null;
  // Inline runs the rows together on one line, for a sheet with a fixed page
  // height (the 5.5in Large Invoice form) where five stacked lines would push
  // the invoice onto a second form.
  if (inline) {
    return (
      <div style={{ marginTop: '4px', textAlign: 'center', fontSize: '9px', lineHeight: 1.3, wordBreak: 'break-word' }}>
        {rows.map(([label, value]) => `${label}: ${value}`).join('  |  ')}
      </div>
    );
  }
  return (
    <div style={{ marginTop: '6px', textAlign: 'center', fontSize: '9px', lineHeight: 1.3, wordBreak: 'break-word' }}>
      {rows.map(([label, value]) => (
        <div key={label}>{label}: {value}</div>
      ))}
    </div>
  );
}
