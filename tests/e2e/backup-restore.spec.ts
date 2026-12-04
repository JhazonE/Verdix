import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { testQuery } from './helpers/db';

/**
 * The back-up and restore the disaster recovery plan tells a store to rely on,
 * run for real: dump the test database, restore it into a throwaway one.
 */

const SCRATCH_DB = 'verdix_restore_scratch';
const ROOT = path.join(__dirname, '../..');

let work: string;

function run(dbName: string, ...args: string[]): string {
  return execFileSync(
    process.execPath,
    [path.join(ROOT, 'node_modules/tsx/dist/cli.mjs'), path.join(__dirname, 'helpers/backup-child.ts'), ...args],
    {
      // A working folder of its own, so nothing lands among real backups.
      cwd: work,
      env: { ...process.env, DB_NAME: dbName, VERDIX_BACKUP_DIR: path.join(work, 'chosen') },
      stdio: 'pipe',
      timeout: 150_000,
    },
  ).toString();
}

test.describe('Back-up and restore', () => {
  test.beforeAll(async () => {
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'verdix-backup-'));
    await testQuery(`DROP DATABASE IF EXISTS ${SCRATCH_DB}`);
    await testQuery(`CREATE DATABASE ${SCRATCH_DB}`);
  });

  test.afterAll(async () => {
    await testQuery(`DROP DATABASE IF EXISTS ${SCRATCH_DB}`);
    fs.rmSync(work, { recursive: true, force: true });
  });

  test('a back-up restores the store into an empty database', async () => {
    test.setTimeout(180_000);
    const [{ db }]: any[] = await testQuery('SELECT DATABASE() AS db');
    const name = run(db, 'backup').match(/FILE=(\S+)/)![1];
    const file = path.join(work, 'chosen', name);
    expect(fs.statSync(file).size).toBeGreaterThan(1000);

    run(SCRATCH_DB, 'restore', name);

    const count = async (schema: string) =>
      Number(((await testQuery(`SELECT COUNT(*) AS n FROM ${schema}.users`)) as any[])[0].n);
    expect(await count(SCRATCH_DB)).toBe(await count(db));
    const tables = async (schema: string) =>
      Number(((await testQuery(
        'SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?', [schema],
      )) as any[])[0].n);
    expect(await tables(SCRATCH_DB)).toBe(await tables(db));
  });

  test('a failed back-up leaves no half file behind', async () => {
    test.setTimeout(180_000);
    const files = () =>
      (fs.readdirSync(work, { recursive: true }) as string[])
        .filter((entry) => fs.statSync(path.join(work, entry)).isFile())
        .sort();
    const before = files();
    expect(() => run('verdix_no_such_database', 'backup')).toThrow();
    expect(files()).toEqual(before);
  });
});
