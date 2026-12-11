'use client';

import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ArrowUp, Folder, FolderPlus, HardDrive, RefreshCw } from 'lucide-react';
import { getApiUrl } from '@/lib/api-config';

interface Listing {
  path: string | null;
  parent: string | null;
  folders: { name: string; path: string }[];
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Where to start: the folder now chosen, if it can be opened. */
  initialPath?: string;
  onSelect: (path: string) => void;
  /** Wording for what the folder is for; defaults to back-ups. */
  title?: string;
  description?: string;
  newFolderPlaceholder?: string;
}

/**
 * Picks a folder (back-ups, e-journals) from the folders of the machine
 * running the server, the one that writes the files, whichever PC the page is
 * open on.
 */
export function FolderPickerDialog({
  open, onOpenChange, initialPath, onSelect,
  title = "Choose Backup Folder",
  description = "Folders on the computer running the Verdix server, which is where backups are written.",
  newFolderPlaceholder = "New folder name (optional), e.g. Verdix Backups",
}: Props) {
  const [listing, setListing] = useState<Listing | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [newFolder, setNewFolder] = useState('');

  const load = async (target: string | null, fallbackToDrives = false) => {
    setLoading(true); setError('');
    try {
      const url = getApiUrl('/settings/backup/folders') + (target ? `?path=${encodeURIComponent(target)}` : '');
      const res = await fetch(url);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to list folders');
      setListing(data);
      setNewFolder('');
    } catch (e: any) {
      if (fallbackToDrives && target) return load(null);
      setError(e.message || 'Failed to list folders');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) load(initialPath || null, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const current = listing?.path ?? null;
  const separator = current && current.includes('/') && !current.includes('\\') ? '/' : '\\';
  const newFolderPath = current && newFolder.trim()
    ? current.replace(/[\\/]+$/, '') + separator + newFolder.trim()
    : null;

  const choose = (path: string) => { onSelect(path); onOpenChange(false); };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <div className="flex items-center gap-2">
          <Button type="button" size="sm" variant="outline" title="Up one level" disabled={loading || current === null} onClick={() => load(listing?.parent ?? null)}>
            <ArrowUp className="h-4 w-4" />
          </Button>
          <Button type="button" size="sm" variant="outline" title="Drives" disabled={loading} onClick={() => load(null)}>
            <HardDrive className="h-4 w-4" />
          </Button>
          <div className="flex-1 truncate rounded-md border bg-muted px-3 py-1.5 font-mono text-xs" title={current ?? 'Drives'}>
            {current ?? 'Drives'}
          </div>
        </div>

        <div className="h-64 overflow-y-auto rounded-md border divide-y">
          {loading ? (
            <div className="flex h-full items-center justify-center text-sm text-muted-foreground"><RefreshCw className="mr-2 h-4 w-4 animate-spin" />Loading…</div>
          ) : error ? (
            <div className="p-4 text-sm text-destructive">{error}</div>
          ) : listing && listing.folders.length === 0 ? (
            <div className="p-4 text-center text-sm text-muted-foreground">No folders here.</div>
          ) : listing?.folders.map((folder) => (
            <button
              key={folder.path}
              type="button"
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted"
              onClick={() => load(folder.path)}
            >
              {current === null ? <HardDrive className="h-4 w-4 shrink-0 text-muted-foreground" /> : <Folder className="h-4 w-4 shrink-0 text-amber-500" />}
              <span className="truncate">{folder.name}</span>
            </button>
          ))}
        </div>

        {current && (
          <div className="flex items-center gap-2">
            <FolderPlus className="h-4 w-4 shrink-0 text-muted-foreground" />
            <Input
              value={newFolder}
              onChange={(e) => setNewFolder(e.target.value)}
              placeholder={newFolderPlaceholder}
              className="h-8"
            />
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="button" disabled={!current || loading} onClick={() => choose(newFolderPath ?? current!)}>
            {newFolderPath ? 'Use New Folder' : 'Select This Folder'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
