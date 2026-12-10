import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkBackupDir, isCompleteDump, listFolders, resolveBackupDir } from '../../lib/backup';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'verdix-backup-'));

try {
  const fallback = path.join(root, 'default');

  // No folder chosen, or a blank one: the default.
  assert.equal(resolveBackupDir(undefined, fallback), fallback);
  assert.equal(resolveBackupDir(null, fallback), fallback);
  assert.equal(resolveBackupDir('   ', fallback), fallback);
  // A chosen folder wins, trimmed and made absolute.
  const chosen = path.join(root, 'usb', 'Verdix');
  assert.equal(resolveBackupDir(`  ${chosen}  `, fallback), chosen);

  // A relative path is refused: it would land beside whichever server ran it.
  assert.match(checkBackupDir('backups') ?? '', /full folder path/);
  // A missing folder is created, and a writable one passes without leaving the probe behind.
  assert.equal(checkBackupDir(chosen), null);
  assert.ok(fs.statSync(chosen).isDirectory());
  assert.deepEqual(fs.readdirSync(chosen), []);
  // A file where the folder should be is refused.
  const file = path.join(root, 'not-a-folder');
  fs.writeFileSync(file, '');
  assert.ok(checkBackupDir(file));

  // Only a dump that mysqldump finished counts as a back-up.
  const whole = path.join(root, 'whole.sql');
  fs.writeFileSync(whole, `-- MySQL dump\nCREATE TABLE t (id int);\n${'x'.repeat(4000)}\n-- Dump completed on 2026-12-10 12:00:01\n`);
  assert.equal(isCompleteDump(whole), true);
  const cut = path.join(root, 'cut.sql');
  fs.writeFileSync(cut, `-- MySQL dump\nCREATE TABLE t (id int);\nINSERT INTO t VALUES (1),(2`);
  assert.equal(isCompleteDump(cut), false);
  const empty = path.join(root, 'empty.sql');
  fs.writeFileSync(empty, '');
  assert.equal(isCompleteDump(empty), false);

  // The folder picker lists folders only, sorted, without dot-folders or files.
  const browse = path.join(root, 'browse');
  for (const name of ['beta', 'Alpha', '.hidden', '$RECYCLE.BIN']) fs.mkdirSync(path.join(browse, name), { recursive: true });
  fs.writeFileSync(path.join(browse, 'a-file.sql'), '');
  const listing = listFolders(browse);
  assert.equal(listing.path, browse);
  assert.equal(listing.parent, root);
  assert.deepEqual(listing.folders.map((f) => f.name), ['Alpha', 'beta']);
  assert.equal(listing.folders[0].path, path.join(browse, 'Alpha'));
  assert.throws(() => listFolders('relative'), /full folder path/);
  assert.throws(() => listFolders(path.join(root, 'missing')), /cannot be opened/);
  // No path: the drives (Windows) or the root, never an error.
  assert.ok(listFolders(null).folders.length > 0);

  console.log('✓ backup-dir tests passed');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
