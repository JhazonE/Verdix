import { cookies } from 'next/headers';
import { query } from './mysql';
import { diffChanges } from './audit-changes';
import { writeAudit } from './audit-log';
import { AUDIT_ACTOR_COOKIE } from './audit-actor';

// Old and new product prices, for the audit trail. For server actions, which
// have no Request to read the actor from.

export async function productPriceSnapshot(id: string): Promise<Record<string, unknown> | null> {
  try {
    const [row] = (await query('SELECT name, price, cost FROM products WHERE id = ?', [id])) as any[];
    return row ? { name: row.name, price: row.price, cost: row.cost } : null;
  } catch (error) {
    console.error('Audit snapshot failed:', error);
    return null;
  }
}

export async function auditProductChange(id: string, before: Record<string, unknown> | null): Promise<void> {
  if (!before) return;
  const after = await productPriceSnapshot(id);
  const changes = after && diffChanges(before, after);
  if (!changes) return;
  let actorId: string | undefined;
  try {
    actorId = (await cookies()).get(AUDIT_ACTOR_COOKIE)?.value;
  } catch {
    // outside a request (a script or a test): no actor to read
  }
  await writeAudit({
    action: 'UPDATE', module: 'PRODUCTS', actorId, referenceId: id, changes,
    description: `Product changed: ${after!.name}`,
  });
}
