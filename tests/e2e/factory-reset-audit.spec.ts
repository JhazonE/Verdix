import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { testQuery } from './helpers/db';

/**
 * The BIR audit trail outlives a factory reset. The reset runs for real, but on
 * a throwaway database of its own: it would wipe the shared test fixtures.
 */

const SCRATCH_DB = 'verdix_reset_scratch';
const ROOT = path.join(__dirname, '../..');

test.describe('Factory reset', () => {
  test.beforeAll(async () => {
    await testQuery(`DROP DATABASE IF EXISTS ${SCRATCH_DB}`);
    await testQuery(`CREATE DATABASE ${SCRATCH_DB}`);
    const tables: any[] = await testQuery(
      `SELECT TABLE_NAME AS name FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'`,
    );
    for (const { name } of tables) {
      await testQuery(`CREATE TABLE ${SCRATCH_DB}.\`${name}\` LIKE \`${name}\``);
    }
  });

  test.afterAll(async () => {
    await testQuery(`DROP DATABASE IF EXISTS ${SCRATCH_DB}`);
  });

  test('wipes the store but keeps the audit trail', async () => {
    test.setTimeout(180_000);
    const run = () =>
      execFileSync(
        process.execPath,
        [path.join(ROOT, 'node_modules/tsx/dist/cli.mjs'), path.join(__dirname, 'helpers/factory-reset-child.ts')],
        { cwd: ROOT, env: { ...process.env, DB_NAME: SCRATCH_DB }, stdio: 'pipe', timeout: 150_000 },
      );
    await testQuery(
      `INSERT INTO ${SCRATCH_DB}.products (id, name, price, stock, sku, availability)
       VALUES ('doomed', 'Doomed Product', 1, 1, 'SKU-DOOMED', 'Available')`,
    );

    run();

    const [{ products }]: any[] = await testQuery(
      `SELECT COUNT(*) AS products FROM ${SCRATCH_DB}.products WHERE id = 'doomed'`,
    );
    expect(Number(products), 'the reset really ran').toBe(0);
    const logs: any[] = await testQuery(`SELECT description FROM ${SCRATCH_DB}.user_activity_logs`);
    expect(logs.map((l) => l.description)).toEqual(['before the reset']);
  });
});
