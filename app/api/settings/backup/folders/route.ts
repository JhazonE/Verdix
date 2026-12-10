import { NextRequest, NextResponse } from 'next/server';
import { listFolders } from '@/lib/backup';

/**
 * The back-up folder picker: the folders on the machine running this server,
 * which is the machine that writes the back-ups. `?path=` lists one folder's
 * subfolders; no path lists the drives.
 */
export async function GET(request: NextRequest) {
  try {
    return NextResponse.json(listFolders(request.nextUrl.searchParams.get('path')));
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to list folders' }, { status: 400 });
  }
}
