import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultEJournalDir, ejournalRoot, readChosenEJournalDir, saveChosenEJournalDir } from '../../lib/ejournal/ejournal-folder';
import { checkBackupDir } from '../../lib/backup';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'verdix-ejournal-'));
const previous = process.env.VERDIX_EJOURNAL_DIR;

try {
  const fallback = path.join(root, 'default');
  process.env.VERDIX_EJOURNAL_DIR = fallback;

  // Nothing chosen: the default, and no setting file is needed to read it.
  assert.equal(defaultEJournalDir(), fallback);
  assert.equal(readChosenEJournalDir(), '');
  assert.equal(ejournalRoot(), fallback);

  // A chosen folder wins and is kept beside the server, in the default folder.
  const chosen = path.join(root, 'usb', 'BIR');
  saveChosenEJournalDir(`  ${chosen}  `);
  assert.equal(readChosenEJournalDir(), chosen);
  assert.equal(ejournalRoot(), chosen);
  assert.ok(fs.existsSync(path.join(fallback, 'ejournal-folder.json')));

  // Blank goes back to the default.
  saveChosenEJournalDir('');
  assert.equal(readChosenEJournalDir(), '');
  assert.equal(ejournalRoot(), fallback);

  // A damaged setting falls back to the default rather than failing a Z-reading's save.
  fs.writeFileSync(path.join(fallback, 'ejournal-folder.json'), '{not json');
  assert.equal(ejournalRoot(), fallback);

  // The writability check names e-journals, not back-ups, when asked to.
  const file = path.join(root, 'locked');
  fs.writeFileSync(file, '');
  assert.match(checkBackupDir('relative') ?? '', /full folder path/);
  assert.ok(checkBackupDir(file, 'E-journals'));
  assert.equal(checkBackupDir(chosen, 'E-journals'), null);

  console.log('✓ e-journal folder: chosen folder wins, blank or damaged setting uses the default');
} finally {
  if (previous === undefined) delete process.env.VERDIX_EJOURNAL_DIR;
  else process.env.VERDIX_EJOURNAL_DIR = previous;
  fs.rmSync(root, { recursive: true, force: true });
}
