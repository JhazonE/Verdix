'use client';

/**
 * A package's assembly / disassembly history (package_assembly_logs), newest
 * first. Reads through the server action only — lib/package-assembly.ts is
 * server-only; its row type is imported as a type, which the build erases.
 */
import { useEffect, useState } from 'react';
import { Boxes, Loader2 } from 'lucide-react';

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useLiveRefresh } from '@/hooks/use-live-refresh';
import { formatCurrency } from '@/lib/utils';
import type { AssemblyLogRow } from '@/lib/package-assembly';

import { getPackageAssemblyHistoryAction } from './package-assembly-actions';

export function PackageAssemblyHistory({ packageId }: { packageId: string }) {
  const [rows, setRows] = useState<AssemblyLogRow[] | null>(null);
  const [reloadSeq, setReloadSeq] = useState(0);

  useEffect(() => {
    let cancelled = false;
    getPackageAssemblyHistoryAction(packageId)
      .then((r) => { if (!cancelled) setRows(r); })
      .catch(() => { if (!cancelled) setRows([]); });
    return () => { cancelled = true; };
  }, [packageId, reloadSeq]);

  // An assembly made from the Inventory page (or another terminal) shows up
  // without reopening the dialog.
  useLiveRefresh(() => setReloadSeq((n) => n + 1));

  return (
    <div className="rounded-xl border bg-card p-4" data-testid="package-assembly-history">
      <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold">
        <Boxes className="h-4 w-4 text-muted-foreground" />
        Assembly History
      </h3>
      {rows === null ? (
        <p className="text-sm text-muted-foreground">
          <Loader2 className="mr-2 inline h-4 w-4 animate-spin" /> Loading…
        </p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No packages have been assembled or disassembled yet.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Date</TableHead>
              <TableHead>Action</TableHead>
              <TableHead className="text-right">Qty</TableHead>
              <TableHead className="text-right">Unit cost</TableHead>
              <TableHead>By</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id} data-testid="package-assembly-history-row">
                <TableCell className="whitespace-nowrap text-sm">{new Date(r.createdAt).toLocaleString()}</TableCell>
                <TableCell className="text-sm">
                  {r.direction === 'assemble' ? 'Assembled' : 'Disassembled'}
                  {r.notes && <span className="block text-xs text-muted-foreground">{r.notes}</span>}
                </TableCell>
                <TableCell className="text-right">{r.quantity}</TableCell>
                <TableCell className="text-right">{r.unitCost == null ? '—' : formatCurrency(r.unitCost)}</TableCell>
                <TableCell className="text-sm">{r.createdByName || r.createdBy || '—'}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
