/**
 * Runs lib/backup in its own process, with its own working folder and database.
 * Only backup-restore.spec.ts uses it.
 *
 *   backup-child.ts backup            prints the new file's name
 *   backup-child.ts restore <file>    only into the scratch database
 */
export {}; // a module of its own, so the names below are not global

const SCRATCH_DB = 'verdix_restore_scratch';

async function main() {
  const [action, file] = process.argv.slice(2);
  const { performBackup, restoreBackup } = await import('../../../lib/backup');
  if (action === 'backup') {
    console.log(`FILE=${await performBackup()}`);
    return;
  }
  // A restore overwrites every table of whatever database it is pointed at.
  if (action !== 'restore' || process.env.DB_NAME !== SCRATCH_DB) {
    throw new Error(`Refusing to restore: DB_NAME must be ${SCRATCH_DB}`);
  }
  await restoreBackup(file);
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error.message);
    process.exit(1);
  },
);
