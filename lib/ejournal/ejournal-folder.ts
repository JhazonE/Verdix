import fs from 'fs';
import path from 'path';
import { dataDir } from '../data-dirs';
import { resolveBackupDir } from '../backup';

/**
 * Where e-journal files are written, chosen in POS Setup → BIR.
 *
 * The choice is a folder on the machine running THIS server (each Electron
 * terminal runs its own), so it is kept in a file beside the server rather
 * than in the shared database: a path such as E:\BIR on one PC may not exist
 * on another. Server only.
 */

const SETTINGS_FILE = 'ejournal-folder.json';

/** The folder e-journals go to when none is chosen. The setting itself always lives here. */
export function defaultEJournalDir(): string {
  return dataDir('EJournals', process.env.VERDIX_EJOURNAL_DIR);
}

function settingsFilePath(): string {
  return path.join(defaultEJournalDir(), SETTINGS_FILE);
}

/** The folder chosen in Settings, or '' when none is chosen or the setting cannot be read. */
export function readChosenEJournalDir(): string {
  const file = settingsFilePath();
  if (!fs.existsSync(file)) return '';
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    return typeof saved?.directory === 'string' ? saved.directory.trim() : '';
  } catch (error) {
    console.error('Failed to read e-journal folder setting:', error);
    return '';
  }
}

/** Saves the chosen folder; blank goes back to the default. */
export function saveChosenEJournalDir(directory: string): void {
  const file = settingsFilePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const trimmed = directory.trim();
  fs.writeFileSync(file, JSON.stringify(trimmed ? { directory: path.resolve(trimmed) } : {}, null, 2), 'utf8');
}

/** Where e-journals are written now: the chosen folder, else the default. */
export function ejournalRoot(): string {
  return resolveBackupDir(readChosenEJournalDir(), defaultEJournalDir());
}
