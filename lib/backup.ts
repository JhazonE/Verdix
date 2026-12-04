import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import { dataDir, mysqlTool } from './data-dirs';

export interface BackupFile {
  name: string;
  size: number;
  created: string;
}

/** Where new back-ups and the schedule are written. */
export function backupDir(): string {
  return dataDir('backups', process.env.VERDIX_BACKUP_DIR);
}

/** The new folder first, then beside the server, where older versions wrote. */
function readableDirs(): string[] {
  return [...new Set([backupDir(), path.join(process.cwd(), 'backups')])];
}

/** The full path of a back-up (or other file in the back-up folders), if there is one. */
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
    // Note: --column-statistics=0 avoids issues with some MySQL versions
    await runMysqlTool('mysqldump', [...args, '--column-statistics=0', `--result-file=${partial}`, database], env);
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
