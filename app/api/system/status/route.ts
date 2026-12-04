import { NextResponse } from 'next/server';
import { query } from '@/lib/mysql';

export const dynamic = 'force-dynamic';

// Polled by the Online/Offline indicator, signed in or not, so it says only
// whether the database answers. /api/health stays database-free for the launcher.
export async function GET() {
  try {
    await query('SELECT 1');
    return NextResponse.json({ online: true });
  } catch (error) {
    console.error('Status check: the database did not answer:', error);
    return NextResponse.json({ online: false }, { status: 503 });
  }
}
