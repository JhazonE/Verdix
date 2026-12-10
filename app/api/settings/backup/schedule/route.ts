
import { NextRequest, NextResponse } from 'next/server';
import { getSchedule, saveSchedule, BackupSchedule } from '@/lib/scheduler';
import { checkBackupDir, defaultBackupDir, resolveBackupDir } from '@/lib/backup';

export async function GET() {
  const schedule = getSchedule();
  const defaultDirectory = defaultBackupDir();
  return NextResponse.json({
    ...schedule,
    directory: schedule.directory ?? '',
    defaultDirectory,
    // Where the next back-up will actually land.
    effectiveDirectory: resolveBackupDir(schedule.directory, defaultDirectory),
  });
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();

    // Quality Assurance: Robust validation
    if (typeof body.enabled !== 'boolean') {
      return NextResponse.json({ error: 'Invalid enabled status' }, { status: 400 });
    }

    if (!['daily', 'weekly'].includes(body.frequency)) {
      return NextResponse.json({ error: 'Invalid frequency. Must be daily or weekly' }, { status: 400 });
    }

    if (!body.time || !/^([01]\d|2[0-3]):([0-5]\d)$/.test(body.time)) {
      return NextResponse.json({ error: 'Invalid time format. Must be HH:MM (24h)' }, { status: 400 });
    }

    if (body.frequency === 'weekly' && (typeof body.dayOfWeek !== 'number' || body.dayOfWeek < 0 || body.dayOfWeek > 6)) {
      return NextResponse.json({ error: 'Invalid day of week for weekly frequency' }, { status: 400 });
    }

    if (body.directory !== undefined && body.directory !== null && typeof body.directory !== 'string') {
      return NextResponse.json({ error: 'Invalid backup folder' }, { status: 400 });
    }

    // Blank means the default folder. A chosen one must be writable now, not
    // discovered unwritable at the next scheduled run.
    const directory = (body.directory ?? '').trim();
    if (directory) {
      const problem = checkBackupDir(directory);
      if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    }

    const newSchedule: BackupSchedule = {
      enabled: body.enabled,
      frequency: body.frequency as 'daily' | 'weekly',
      time: body.time,
      dayOfWeek: body.dayOfWeek,
      ...(directory ? { directory } : {}),
    };

    saveSchedule(newSchedule);

    return NextResponse.json({
      success: true,
      message: 'Schedule updated',
      effectiveDirectory: resolveBackupDir(directory, defaultBackupDir()),
    });
  } catch (error) {
    console.error('Failed to save backup schedule:', error);
    return NextResponse.json({ error: 'Failed to update schedule' }, { status: 500 });
  }
}
