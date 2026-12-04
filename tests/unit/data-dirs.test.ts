import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dataDir, mysqlTool } from '../../lib/data-dirs';

// A temp tree standing in for the two ways the server runs.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'verdix-dirs-'));
const touch = (...parts: string[]) => {
  const file = path.join(root, ...parts);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '');
  return file;
};
const checkout = path.join(root, 'checkout');
const installed = path.join(root, 'installed');
const programData = path.join(root, 'ProgramData');
fs.mkdirSync(checkout, { recursive: true });
touch('installed', 'node.exe');
touch('installed', 'server.js');
const bundledDump = touch('installed', 'mysql', 'bin', 'mysqldump.exe');

try {
  const env = { ProgramData: programData };

  // A source checkout (or a hosted server) keeps its data beside itself.
  assert.equal(dataDir('backups', undefined, { cwd: checkout, env }), path.join(checkout, 'backups'));

  // An installed copy sits in Program Files, which the signed-in user cannot
  // write to, so its data goes to ProgramData.
  assert.equal(dataDir('backups', undefined, { cwd: installed, env }), path.join(programData, 'Verdix', 'backups'));
  assert.equal(dataDir('EJournals', undefined, { cwd: installed, env }), path.join(programData, 'Verdix', 'EJournals'));

  // An explicit folder wins.
  assert.equal(dataDir('backups', 'E:/usb', { cwd: installed, env }), 'E:/usb');

  // The bundled MySQL tools are used when they are there; the installer does
  // not put them on PATH.
  assert.equal(mysqlTool('mysqldump', installed), bundledDump);
  assert.equal(mysqlTool('mysqldump', checkout), 'mysqldump');

  console.log('✓ installed copies write to ProgramData and use the bundled MySQL tools');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
