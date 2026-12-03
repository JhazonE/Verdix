import { NextResponse } from 'next/server';
import { resolveDbMode } from '@/lib/db-mode';

export const dynamic = 'force-dynamic';

// Read by the login screens, before anyone is signed in, so it returns only the
// mode — never the host or any other connection detail.
export async function GET() {
  return NextResponse.json({ mode: resolveDbMode(process.env.DB_HOST) });
}
