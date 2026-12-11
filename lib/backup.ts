import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import { dataDir, mysqlTool } from './data-dirs';

export interface BackupFile {
  name: string;
  size: number;
  created: string;
}

export interface BackupSchedule {
  enabled: boolean;
  frequency: 'daily' | 'weekly';
  time: string;
  dayOfWeek?: number;
  /** The folder back-ups are written to, chosen in Settings. Absent or blank: the default. */
  directory?: string;
}

const SCHEDULE_FILE = 'schedule.json';

/** The folder back-ups go to when none is chosen. The schedule itself always lives here. */
export function defaultBackupDir(): string {
  return dataDir('backups', process.env.VERDIX_BACKUP_DIR);
}

/** Where older versions kept back-ups and the schedule: beside the server. */
function legacyBackupDir(): string {
  return path.join(process.cwd(), 'backups');
}

/** Where the schedule is written. Fixed, so a chosen folder can always be found again. */
export function scheduleFilePath(): string {
  return path.join(defaultBackupDir(), SCHEDULE_FILE);
}

/** The saved schedule as written, or null when there is none or it cannot be read. */
export function readSavedSchedule(): Partial<BackupSchedule> | null {
  for (const dir of new Set([defaultBackupDir(), legacyBackupDir()])) {
    const file = path.join(dir, SCHEDULE_FILE);
    if (!fs.existsSync(file)) continue;
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      console.error('Failed to read backup schedule:', error);
      return null;
    }
  }
  return null;
}

/** The chosen folder, or the default when none is chosen. */
export function resolveBackupDir(chosen: string | undefined | null, fallback: string): string {
  const trimmed = (chosen ?? '').trim();
  return trimmed ? path.resolve(trimmed) : fallback;
}

/** Where new back-ups are written: the folder chosen in Settings, else the default. */
export function backupDir(): string {
  return resolveBackupDir(readSavedSchedule()?.directory, defaultBackupDir());
}

/**
 * Checks that back-ups can be written to `dir`, creating it if it is missing.
 * Returns why not, or null when it is usable. The check writes and removes a
 * small file, since a folder can exist and still refuse writes (a read-only
 * share, a USB stick with its lock switch on, Program Files). `what` names the
 * files in the message, since the e-journal folder shares this check.
 */
export function checkBackupDir(dir: string, what = 'Backups'): string | null {
  if (!path.isAbsolute(dir)) return 'Enter a full folder path, such as D:\\Backups\\Verdix.';
  if (fs.existsSync(dir) && !fs.statSync(dir).isDirectory()) return 'That path is a file, not a folder.';
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (error: any) {
    return `The folder cannot be created: ${describeFsError(error)}`;
  }
  const probe = path.join(dir, `.verdix-write-test-${process.pid}-${Date.now()}`);
  try {
    fs.writeFileSync(probe, 'ok');
    fs.rmSync(probe, { force: true });
  } catch (error: any) {
    return `${what} cannot be saved in that folder: ${describeFsError(error)}`;
  }
  return null;
}

export interface FolderListing {
  /** The folder listed, or null for the list of drives. */
  path: string | null;
  /** One level up, or null at the list of drives. */
  parent: string | null;
  folders: { name: string; path: string }[];
}

/** Folders Windows keeps for itself, which are no place for back-ups. */
const HIDDEN_FOLDER = /^(\$|System Volume Information$|Recovery$|Config\.Msi$)/i;

/**
 * The folders the back-up folder picker shows, as seen by THIS server, which
 * is the machine that writes the back-ups. No path: the drives (or `/`).
 * Folder names only; files are never listed.
 */
export function listFolders(dir?: string | null): FolderListing {
  if (!dir) {
    if (process.platform !== 'win32') return listFolders('/');
    const drives = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')
      .map((letter) => `${letter}:\\`)
      .filter((root) => { try { return fs.statSync(root).isDirectory(); } catch { return false; } });
    return { path: null, parent: null, folders: drives.map((root) => ({ name: root, path: root })) };
  }
  if (!path.isAbsolute(dir)) throw new Error('Enter a full folder path, such as D:\\Backups\\Verdix.');
  const resolved = path.resolve(dir);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(resolved, { withFileTypes: true });
  } catch (error: any) {
    throw new Error(`That folder cannot be opened: ${describeFsError(error)}`);
  }
  const up = path.dirname(resolved);
  return {
    path: resolved,
    // At a drive root the next step up is the list of drives.
    parent: up === resolved ? null : up,
    folders: entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !HIDDEN_FOLDER.test(entry.name))
      .map((entry) => ({ name: entry.name, path: path.join(resolved, entry.name) }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })),
  };
}

function describeFsError(error: any): string {
  switch (error?.code) {
    case 'ENOENT': return 'the drive or network location does not exist or is not connected.';
    case 'EACCES':
    case 'EPERM': return 'Windows does not allow this program to write there.';
    case 'EROFS': return 'the drive is read-only.';
    case 'ENOSPC': return 'the drive is full.';
    case 'EEXIST':
    case 'ENOTDIR': return 'part of that path is a file, not a folder.';
    default: return String(error?.code || error?.message || error);
  }
}

/** The chosen folder first, then the default and the old one, so earlier back-ups stay listed. */
function readableDirs(): string[] {
  return [...new Set([backupDir(), defaultBackupDir(), legacyBackupDir()])];
}

/** The full path of a back-up, if there is one. */
export function findBackupFile(filename: string): string | null {
  const name = path.basename(filename);
  for (const dir of readableDirs()) {
    const file = path.join(dir, name);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

export function getBackupFiles(): BackupFile[] {
  const found = new Map<string, BackupFile>();
  for (const dir of readableDirs()) {
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.sql') || found.has(name)) continue;
      const stats = fs.statSync(path.join(dir, name));
      found.set(name, { name, size: stats.size, created: stats.birthtime.toISOString() });
    }
  }
  return [...found.values()].sort((a, b) => new Date(b.created).getTime() - new Date(a.created).getTime());
}

/**
 * mysqldump ends every dump it finishes with this line. A dump cut short (the
 * disk filled, the connection dropped mid-table) can still exit cleanly on
 * some failures, so the line is what proves the file is whole.
 */
const DUMP_COMPLETE = '-- Dump completed';

export function isCompleteDump(file: string): boolean {
  const { size } = fs.statSync(file);
  if (size === 0) return false;
  const tailLength = Math.min(size, 512);
  const buffer = Buffer.alloc(tailLength);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, buffer, 0, tailLength, size - tailLength);
  } finally {
    fs.closeSync(fd);
  }
  return buffer.toString('utf8').includes(DUMP_COMPLETE);
}

function connection() {
  return {
    args: [
      '-h', process.env.DB_HOST || 'localhost',
      '-P', process.env.DB_PORT || '3306',
      '-u', process.env.DB_USER || 'root',
    ],
    database: process.env.DB_NAME || 'verdix',
    // The password goes in the environment: not on the command line, and no quoting.
    env: { ...process.env, MYSQL_PWD: process.env.DB_PASSWORD || '' },
  };
}

/** Runs a MySQL tool, optionally feeding it a file, and fails with what it said. */
function runMysqlTool(tool: 'mysql' | 'mysqldump', args: string[], env: NodeJS.ProcessEnv, inputFile?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const input = inputFile ? fs.openSync(inputFile, 'r') : 'ignore';
    const child = spawn(mysqlTool(tool), args, { env, windowsHide: true, stdio: [input, 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr?.on('data', (chunk) => { stderr += chunk; });
    const done = (error?: Error) => {
      if (typeof input === 'number') fs.closeSync(input);
      if (error) reject(error);
      else resolve();
    };
    child.once('error', (error) => done(error));
    child.once('close', (code) => done(code === 0 ? undefined : new Error(`${tool} exited with ${code}: ${stderr.trim()}`)));
  });
}

export async function performBackup(): Promise<string> {
  const dir = backupDir();
  fs.mkdirSync(dir, { recursive: true });

  const { args, database, env } = connection();
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `backup-${database}-${timestamp}.sql`;
  const filePath = path.join(dir, filename);
  // Written under another name first, so a failed dump never looks like a back-up.
  const partial = `${filePath}.partial`;

  try {
    await runMysqlTool('mysqldump', [
      ...args,
      // Avoids issues with some MySQL versions.
      '--column-statistics=0',
      // One consistent snapshot of every table, read without locking them, so
      // the tills keep selling while it runs and no sale is half in the file
      // (its sale row in, its items out). Every table is InnoDB.
      '--single-transaction',
      // Without this a server with GTIDs on writes a SET @@GLOBAL.GTID_PURGED
      // that refuses to restore into any server that has run a transaction.
      '--set-gtid-purged=OFF',
      `--result-file=${partial}`,
      database,
    ], env);
    if (!isCompleteDump(partial)) throw new Error('mysqldump finished but the file has no "Dump completed" line');
    fs.renameSync(partial, filePath);
    return filename;
  } catch (error) {
    fs.rmSync(partial, { force: true });
    console.error('Backup command failed:', error);
    throw new Error('Failed to execute mysqldump');
  }
}

export async function restoreBackup(filename: string): Promise<void> {
  const filePath = findBackupFile(filename);

  if (!filePath) {
    throw new Error('Backup file not found');
  }

  const { args, database, env } = connection();
  try {
    await runMysqlTool('mysql', [...args, database], env, filePath);
  } catch (error) {
    console.error('Restore command failed:', error);
    throw new Error('Failed to execute mysql restore');
  }
}
