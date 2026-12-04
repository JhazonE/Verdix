/**
 * The BIR Reset Counter counts how often a terminal's accumulated sales total
 * (the sum of its Z-readings) has been reset. The only things that reset it are
 * the data wipes in Data Management.
 */

type Connection = { query: (sql: string, params?: any[]) => Promise<any> };

/** Terminals that hold something a wipe of sales data would reset. */
export async function terminalsWithAccumulatedTotal(connection: Connection): Promise<string[]> {
  const ids = new Set<string>();
  // Two queries rather than a UNION: the tables' collations differ on some installs.
  for (const sql of [
    'SELECT DISTINCT terminal_id AS id FROM z_readings',
    'SELECT DISTINCT terminal_id AS id FROM pos_transactions WHERE is_training = 0',
  ]) {
    const [rows] = await connection.query(sql);
    for (const row of rows as any[]) if (row.id) ids.add(String(row.id));
  }
  return [...ids];
}

/** Call BEFORE the sales tables are emptied. */
export async function countAccumulatedTotalReset(connection: Connection): Promise<void> {
  const ids = await terminalsWithAccumulatedTotal(connection);
  if (ids.length === 0) return;
  await connection.query(
    'UPDATE pos_terminals SET reset_counter = COALESCE(reset_counter, 0) + 1 WHERE id IN (?)',
    [ids],
  );
}

/**
 * A factory reset recreates the terminals, so their counter has to be read
 * before the wipe and written back after: the highest one, plus one when there
 * was a total to reset.
 */
export async function resetCounterAfterWipe(connection: Connection): Promise<number> {
  const [rows] = await connection.query('SELECT COALESCE(MAX(reset_counter), 0) AS highest FROM pos_terminals');
  const highest = Number((rows as any[])[0]?.highest) || 0;
  const hadTotal = (await terminalsWithAccumulatedTotal(connection)).length > 0;
  return hadTotal ? highest + 1 : highest;
}
