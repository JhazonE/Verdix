import fs from 'fs';
import path from 'path';

/**
 * Where the server keeps files of its own, and which MySQL tools it runs.
 * Server only.
 */

interface DirContext {
  cwd?: string;
  env?: Record<string, string | undefined>;
}

/** An installed copy runs the packaged server beside its own node.exe. */
function isInstalled(cwd: string): boolean {
  return fs.existsSync(path.join(cwd, 'node.exe')) && fs.existsSync(path.join(cwd, 'server.js'));
}

/**
 * The folder for back-ups or e-journals. An installed copy lives in Program
 * Files, which the signed-in user cannot write to, so its data goes to
 * ProgramData\Verdix (opened to users by the installer). Anything else keeps
 * it beside itself. `override` is the folder set in the environment, if any.
 */
export function dataDir(name: 'backups' | 'EJournals', override?: string, context: DirContext = {}): string {
  if (override) return override;
  const cwd = context.cwd ?? process.cwd();
  if (!isInstalled(cwd)) return path.join(cwd, name);
  const env = context.env ?? process.env;
  return path.join(env.ProgramData || 'C:\\ProgramData', 'Verdix', name);
}

/** The MySQL tool shipped with the installer, else whatever is on PATH. */
export function mysqlTool(name: 'mysql' | 'mysqldump', cwd: string = process.cwd()): string {
  const bundled = path.join(cwd, 'mysql', 'bin', `${name}.exe`);
  return fs.existsSync(bundled) ? bundled : name;
}
