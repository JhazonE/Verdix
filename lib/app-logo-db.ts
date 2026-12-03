import { createHash } from 'crypto';
import { query } from './mysql';

/**
 * Server side of the custom system logo. It lives in its own one-row table
 * rather than on `pos_settings`, so the image is not dragged along by every
 * settings read. In the database (not on disk) so all terminals sharing it, and
 * hosted deployments with no persistent disk, see the same logo.
 */

// The table check runs once per server process, not once per request.
let tableReady = false;

async function run(sql: string, params: unknown[] = []): Promise<any> {
  if (!tableReady) {
    await query(
      `CREATE TABLE IF NOT EXISTS app_logo (
         id TINYINT NOT NULL PRIMARY KEY,
         data MEDIUMTEXT NOT NULL,
         version VARCHAR(16) NOT NULL
       )`
    );
    tableReady = true;
  }
  try {
    return await query(sql, params as any[]);
  } catch (e: any) {
    // Dropped under a running server (factory reset): recreate next time.
    if (e?.code === 'ER_NO_SUCH_TABLE') tableReady = false;
    throw e;
  }
}

export async function readLogoVersion(): Promise<string | null> {
  const rows = await run('SELECT version FROM app_logo WHERE id = 1');
  return rows?.[0]?.version ?? null;
}

export async function readLogo(): Promise<{ data: string; version: string } | null> {
  const rows = await run('SELECT data, version FROM app_logo WHERE id = 1');
  return rows?.[0] ?? null;
}

/** Saves the base64 PNG (or removes it with null) and returns the new version. */
export async function writeLogo(base64: string | null): Promise<string | null> {
  if (base64 === null) {
    await run('DELETE FROM app_logo WHERE id = 1');
    return null;
  }
  const version = createHash('sha256').update(base64).digest('hex').slice(0, 16);
  await run(
    `INSERT INTO app_logo (id, data, version) VALUES (1, ?, ?)
     ON DUPLICATE KEY UPDATE data = VALUES(data), version = VALUES(version)`,
    [base64, version]
  );
  return version;
}
