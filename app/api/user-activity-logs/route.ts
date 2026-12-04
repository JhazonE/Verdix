import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/mysql';
import { ensureAuditSchema } from '@/lib/audit-log';
import { v4 as uuidv4 } from 'uuid';

export async function GET(request: NextRequest) {
  try {
    await ensureAuditSchema();

    const { searchParams } = new URL(request.url);
    const limit = Math.min(parseInt(searchParams.get('limit') || '50'), 200);
    const offset = parseInt(searchParams.get('offset') || '0');
    const module = searchParams.get('module');
    const action = searchParams.get('action');
    const userUid = searchParams.get('userUid');
    const search = searchParams.get('search');
    const dateFrom = searchParams.get('dateFrom');
    const dateTo = searchParams.get('dateTo');

    const conditions: string[] = [];
    const params: any[] = [];

    if (module && module !== 'ALL') {
      conditions.push('module = ?');
      params.push(module);
    }
    if (action && action !== 'ALL') {
      conditions.push('action = ?');
      params.push(action);
    }
    if (userUid && userUid !== 'ALL') {
      conditions.push('user_uid = ?');
      params.push(userUid);
    }
    if (search) {
      conditions.push('(description LIKE ? OR user_name LIKE ? OR reference_id LIKE ?)');
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
    if (dateFrom) {
      conditions.push('created_at >= ?');
      params.push(dateFrom);
    }
    if (dateTo) {
      conditions.push('created_at <= ?');
      params.push(`${dateTo} 23:59:59`);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const [logs, countResult] = await Promise.all([
      query(
        `SELECT id, user_uid, user_name, action, module, description, reference_id, created_at, source, changes
         FROM user_activity_logs ${where}
         ORDER BY created_at DESC LIMIT ? OFFSET ?`,
        [...params, limit, offset]
      ),
      query(
        `SELECT COUNT(*) as total FROM user_activity_logs ${where}`,
        params
      ),
    ]);

    return NextResponse.json({
      success: true,
      data: logs,
      total: countResult[0]?.total ?? 0,
    });
  } catch (error: any) {
    console.error('Error fetching activity logs:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    await ensureAuditSchema();

    const body = await request.json();
    const { userUid, userName, action, module, description, referenceId } = body;

    if (!userUid || !action || !module || !description) {
      return NextResponse.json(
        { success: false, error: 'userUid, action, module, and description are required' },
        { status: 400 }
      );
    }

    const id = uuidv4();
    await query(
      `INSERT INTO user_activity_logs (id, user_uid, user_name, action, module, description, reference_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, userUid, userName || 'Unknown', action, module, description, referenceId || null]
    );

    return NextResponse.json({ success: true, id });
  } catch (error: any) {
    console.error('Error creating activity log:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
