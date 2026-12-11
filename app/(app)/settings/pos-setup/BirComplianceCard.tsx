'use client';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { useEffect, useState } from 'react';
import { FileText, FolderOpen, RotateCcw } from 'lucide-react';
import { getApiUrl } from '@/lib/api-config';
import type { PosSettings } from './pos-setup-types';
import { SupplierAccreditationFields } from './SupplierAccreditationFields';
import { FolderPickerDialog } from '../data-management/FolderPickerDialog';

interface EJournalFolder {
  /** The folder chosen here, or '' for the default. */
  directory: string;
  defaultDirectory: string;
  /** Where the next e-journal will land. */
  effectiveDirectory: string;
}

type SetFn = <K extends keyof PosSettings>(key: K, value: PosSettings[K]) => void;

interface Props { settings: PosSettings; set: SetFn; }

export function BirComplianceCard({ settings, set }: Props) {
  const [folder, setFolder] = useState<EJournalFolder | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [savingFolder, setSavingFolder] = useState(false);
  const [folderError, setFolderError] = useState('');

  useEffect(() => {
    fetch(getApiUrl('/sales/ejournal/folder'))
      .then((res) => res.json())
      .then((data) => { if (data?.effectiveDirectory) setFolder(data); })
      .catch(() => { /* the default still applies; Browse reports a real problem */ });
  }, []);

  /** Saves the folder at once: the automatic saves (Z-reading, voids) use it too, not only this button. */
  const saveFolder = async (directory: string) => {
    setSavingFolder(true); setFolderError('');
    try {
      const res = await fetch(getApiUrl('/sales/ejournal/folder'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ directory }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Failed to save the e-journal folder');
      setFolder(data);
    } catch (e: any) {
      setFolderError(e.message || 'Failed to save the e-journal folder');
    } finally {
      setSavingFolder(false);
    }
  };

  const downloadEJournal = async () => {
    const date = (document.getElementById('ejournal-date') as HTMLInputElement)?.value;
    if (!date) return;
    try {
      const res = await fetch(getApiUrl('/sales/ejournal/save'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date, terminalId: 'all' }),
      });
      const data = await res.json();
      if (data.success) {
        alert(`E-Journal saved (${data.files.length} files) to:\n${data.dir}`);
      } else {
        alert(`Failed to save e-journal: ${data.error || 'unknown error'}`);
      }
    } catch (e: any) {
      alert(`Failed to save e-journal: ${e.message}`);
    }
  };

  return (
    <Card className="border-blue-200 bg-blue-50/30 dark:border-blue-500/30 dark:bg-blue-500/10">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-blue-700 dark:text-blue-400">
          <FileText className="h-5 w-5" />
          BIR Compliance (RMO 24-2023)
        </CardTitle>
        <CardDescription>Features required for BIR Cashering / POS System compliance</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-xs text-blue-700/70 dark:text-blue-300/70">
          MIN, Serial Number, BIR Accreditation No., and Permit to Use (PTU) No. + Date Issued are configured
          per machine under Settings → POS Terminals, since each accredited unit has its own.
        </p>

        <SupplierAccreditationFields settings={settings} set={set} />

        <div className="flex items-center justify-between pt-4 border-t border-blue-100 dark:border-blue-500/20">
          <div className="space-y-0.5">
            <Label htmlFor="isTrainingMode" className="text-blue-900 dark:text-blue-200 font-semibold">Training Mode</Label>
            <p className="text-sm text-blue-700/70 dark:text-blue-300/70">
              Transactions made in Training Mode are tagged and excluded from official totals.
              <br /><span className="text-xs font-bold text-red-600 dark:text-red-400 font-mono">WARNING: TURN OFF BEFORE ACTUAL DEPLOYMENT</span>
            </p>
          </div>
          <Switch id="isTrainingMode" checked={!!settings.isTrainingMode} onCheckedChange={v => set('isTrainingMode', v)} className="data-[state=checked]:bg-blue-600" />
        </div>

        <div className="flex items-center justify-between pt-4 border-t border-blue-100 dark:border-blue-500/20">
          <div className="space-y-0.5">
            <Label className="text-blue-900 dark:text-blue-200 font-semibold">Electronic Journal (e-Journal)</Label>
            <p className="text-sm text-blue-700/70 dark:text-blue-300/70">Generate daily transaction logs for BIR audit (RMO No. 24-2023)</p>
          </div>
          <div className="flex gap-2">
            <Input type="date" defaultValue={new Date().toISOString().split('T')[0]} className="w-[150px] bg-white dark:bg-blue-500/10 dark:border-blue-500/30" id="ejournal-date" />
            <Button variant="outline" size="sm" className="border-blue-200 text-blue-700 hover:bg-blue-100 dark:border-blue-500/30 dark:text-blue-300 dark:hover:bg-blue-500/20" onClick={downloadEJournal}>
              Save E-Journal
            </Button>
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="ejournal-folder" className="text-blue-900 dark:text-blue-200">E-Journal Folder</Label>
          <div className="flex gap-2">
            <Input
              id="ejournal-folder"
              readOnly
              value={folder?.effectiveDirectory ?? ''}
              placeholder="Loading…"
              title={folder?.effectiveDirectory}
              className="flex-1 font-mono text-xs bg-white dark:bg-blue-500/10 dark:border-blue-500/30"
            />
            <Button type="button" variant="outline" size="sm" disabled={savingFolder} onClick={() => setPickerOpen(true)} className="border-blue-200 text-blue-700 hover:bg-blue-100 dark:border-blue-500/30 dark:text-blue-300 dark:hover:bg-blue-500/20" title="Choose where e-journals are saved">
              <FolderOpen className="mr-2 h-4 w-4" />Browse
            </Button>
            {folder?.directory ? (
              <Button type="button" variant="ghost" size="sm" disabled={savingFolder} onClick={() => saveFolder('')} title={`Go back to the default folder: ${folder.defaultDirectory}`}>
                <RotateCcw className="mr-2 h-4 w-4" />Default
              </Button>
            ) : null}
          </div>
          {folderError ? (
            <p className="text-xs text-red-600 dark:text-red-400">{folderError}</p>
          ) : (
            <p className="text-xs text-blue-700/70 dark:text-blue-300/70">
              On the computer running the Verdix server. Used by Save E-Journal and by the automatic saves after each Z-reading, X-reading, void and return; each day goes in its own dated subfolder.
            </p>
          )}
          <FolderPickerDialog
            open={pickerOpen}
            onOpenChange={setPickerOpen}
            initialPath={folder?.effectiveDirectory}
            onSelect={saveFolder}
            title="Choose E-Journal Folder"
            description="Folders on the computer running the Verdix server, which is where e-journal files are written."
            newFolderPlaceholder="New folder name (optional), e.g. BIR E-Journal"
          />
        </div>
      </CardContent>
    </Card>
  );
}
