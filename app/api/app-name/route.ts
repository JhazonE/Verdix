import { NextRequest, NextResponse } from 'next/server';
import { query } from '../../../lib/mysql';
import { readLogoVersion } from '../../../lib/app-logo-db';
import { APP_NAME_MAX_LENGTH, normalizeAppName } from '@/lib/app-name';

/**
 * Store-wide system name (Developer Options → System Name).
 *
 * Stored on the single `pos_settings` row so every terminal sharing the
 * database shows the same name; NULL means the original name. Its own endpoint
 * for the same reason as /api/app-theme: every page of every terminal reads it.
 */

// The column check runs once per server process, not once per request.
let columnReady = false;

async function ensureColumn() {
  if (columnReady) return;
  const cols: any = await query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pos_settings' AND COLUMN_NAME = 'app_name'`
  );
  if (!cols?.length) {
    try {
      await query(`ALTER TABLE pos_settings ADD COLUMN app_name VARCHAR(${APP_NAME_MAX_LENGTH}) NULL`);
    } catch (e: any) {
      // Another terminal added it between our check and the ALTER.
      if (e?.code !== 'ER_DUP_FIELDNAME') throw e;
    }
  }
  columnReady = true;
}

export async function GET() {
  try {
    await ensureColumn();
    const rows: any = await query('SELECT app_name FROM pos_settings LIMIT 1');
    // Left out (not null) if unreadable, so clients keep the logo they have.
    const logoVersion = await readLogoVersion().catch(() => undefined);
    return NextResponse.json({ success: true, name: normalizeAppName(rows?.[0]?.app_name), logoVersion });
  } catch (error) {
    console.error('Error fetching app name:', error);
    // success:false tells the client to keep whatever it already shows.
    return NextResponse.json({ success: false, error: 'Failed to fetch system name' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    // null (or an empty string) resets to the original name.
    if (body?.name !== null && typeof body?.name !== 'string') {
      return NextResponse.json({ success: false, error: 'name must be a string or null' }, { status: 400 });
    }
    const name = normalizeAppName(body.name);

    await ensureColumn();
    const existing: any = await query('SELECT id FROM pos_settings LIMIT 1');
    if (!existing?.length) {
      return NextResponse.json(
        { success: false, error: 'POS settings have not been initialised yet' },
        { status: 409 }
      );
    }

    await query('UPDATE pos_settings SET app_name = ? WHERE id = ?', [name, existing[0].id]);
    return NextResponse.json({ success: true, name });
  } catch (error) {
    console.error('Error updating app name:', error);
    return NextResponse.json({ success: false, error: 'Failed to update system name' }, { status: 500 });
  }
}
