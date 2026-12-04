import { randomUUID } from 'crypto';
import { query } from './mysql';
import type { AuditChanges } from './audit-changes';
export { actorFrom } from './audit-actor';

// The audit trail entries the server writes itself, so they exist whether or
// not the browser cooperates. The API has no server-side authentication, so the
// actor is whoever the request says it is.

export type AuditModule = 'POS' | 'SALES' | 'PRODUCTS' | 'USERS' | 'SETTINGS';

export interface AuditEntry {
  action: string;
  module: AuditModule;
  description: string;
  actorId?: string | null;
  /** Used when the id resolves to no user (a failed login's typed name). */
  actorName?: string | null;
  referenceId?: string | null;
  changes?: AuditChanges | null;
}

let ready: Promise<void> | null = null;

export function ensureAuditSchema(): Promise<void> {
  ready ??= createSchema().catch((error) => {
    ready = null;
    throw error;
  });
  return ready;
}

async function createSchema() {
  await query(`
    CREATE TABLE IF NOT EXISTS user_activity_logs (
      id VARCHAR(36) PRIMARY KEY,
      user_uid VARCHAR(255) NOT NULL,
      user_name VARCHAR(255) NOT NULL,
      action VARCHAR(100) NOT NULL,
      module VARCHAR(100) NOT NULL,
      description TEXT NOT NULL,
      reference_id VARCHAR(255) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_user_uid (user_uid),
      INDEX idx_module (module),
      INDEX idx_action (action),
      INDEX idx_created_at (created_at)
    )
  `);
  const columns = (await query(
    "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = 'user_activity_logs' AND TABLE_SCHEMA = DATABASE()"
  )) as any[];
  const have = new Set(columns.map((c) => c.COLUMN_NAME));
  const add = async (name: string, definition: string) => {
    if (have.has(name)) return;
    try {
      await query(`ALTER TABLE user_activity_logs ADD COLUMN ${name} ${definition}`);
    } catch (error: any) {
      if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
    }
  };
  // 'server' rows were written by the route that did the thing.
  await add('source', "VARCHAR(10) NOT NULL DEFAULT 'client'");
  await add('changes', 'JSON NULL');
}

export async function userName(uid: string): Promise<string | null> {
  const [user] = (await query('SELECT display_name, username FROM users WHERE uid = ?', [uid])) as any[];
  return user?.display_name || user?.username || null;
}

/** Records one action. Never throws: the action it describes has already happened. */
export async function writeAudit(entry: AuditEntry): Promise<void> {
  try {
    await ensureAuditSchema();
    const uid = entry.actorId || 'unknown';
    const name = (entry.actorId ? await userName(entry.actorId) : null) || entry.actorName || 'Unknown';
    await query(
      `INSERT INTO user_activity_logs (id, user_uid, user_name, action, module, description, reference_id, source, changes)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'server', ?)`,
      [
        randomUUID(), uid.slice(0, 255), name.slice(0, 255), entry.action, entry.module,
        entry.description, entry.referenceId ?? null,
        entry.changes ? JSON.stringify(entry.changes) : null,
      ]
    );
  } catch (error) {
    console.error('Audit log write failed:', error);
  }
}
