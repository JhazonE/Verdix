import { query } from './mysql';

// x_readings.reading_data keeps the reading exactly as it was filed, so the
// e-journal can copy it. Migration 166; added here too for installs that have
// not run it.

let done = false;

export async function ensureXReadingSnapshotColumn(): Promise<void> {
  if (done) return;
  try {
    const columns = (await query(
      "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = 'x_readings' AND TABLE_SCHEMA = DATABASE()"
    )) as any[];
    if (!columns.length) return; // no table yet
    if (!columns.some((c) => c.COLUMN_NAME === 'reading_data')) {
      await query('ALTER TABLE x_readings ADD COLUMN reading_data JSON NULL');
    }
    done = true;
  } catch (error: any) {
    if (error?.code === 'ER_DUP_FIELDNAME') { done = true; return; }
    throw error;
  }
}
