/**
 * Runs a real factory reset in its own process, because lib/mysql binds its
 * pool to DB_NAME when first loaded. Only factory-reset-audit.spec.ts uses it.
 */
export {}; // a module of its own, so the names below are not global

const SCRATCH_DB = 'verdix_reset_scratch';

async function main() {
  // A factory reset empties every table of whatever database it is pointed at.
  if (process.env.DB_NAME !== SCRATCH_DB) {
    throw new Error(`Refusing to run: DB_NAME must be ${SCRATCH_DB}`);
  }
  const { query } = await import('../../../lib/mysql');
  const [{ db }] = (await query('SELECT DATABASE() AS db')) as any[];
  if (db !== SCRATCH_DB) throw new Error(`Refusing to run against ${db}`);

  const { writeAudit } = await import('../../../lib/audit-log');
  const { runFactoryReset } = await import('../../../lib/factory-reset');
  await writeAudit({ action: 'SALE', module: 'POS', description: 'before the reset' });
  await runFactoryReset();
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
