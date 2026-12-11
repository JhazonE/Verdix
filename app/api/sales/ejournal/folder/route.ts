import { NextRequest, NextResponse } from 'next/server';
import { checkBackupDir } from '@/lib/backup';
import { defaultEJournalDir, ejournalRoot, readChosenEJournalDir, saveChosenEJournalDir } from '@/lib/ejournal/ejournal-folder';

/** The e-journal folder on the machine running this server. */
function describe() {
  return {
    directory: readChosenEJournalDir(),
    defaultDirectory: defaultEJournalDir(),
    // Where the next e-journal (manual or automatic) will actually land.
    effectiveDirectory: ejournalRoot(),
  };
}

export async function GET() {
  return NextResponse.json(describe());
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    if (body.directory !== undefined && body.directory !== null && typeof body.directory !== 'string') {
      return NextResponse.json({ success: false, error: 'Invalid e-journal folder' }, { status: 400 });
    }
    // Blank means the default folder. A chosen one must be writable now, not
    // discovered unwritable at the next Z-reading's automatic save.
    const directory = (body.directory ?? '').trim();
    if (directory) {
      const problem = checkBackupDir(directory, 'E-journals');
      if (problem) return NextResponse.json({ success: false, error: problem }, { status: 400 });
    }
    saveChosenEJournalDir(directory);
    return NextResponse.json({ success: true, ...describe() });
  } catch (error: any) {
    console.error('Failed to save e-journal folder:', error);
    return NextResponse.json({ success: false, error: error?.message || 'Failed to save e-journal folder' }, { status: 500 });
  }
}
