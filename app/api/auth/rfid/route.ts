import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/mysql';
import { writeAudit } from '@/lib/audit-log';
import { canApprove } from '@/lib/approver-permission';
import { ensureUserRfidColumn } from '@/lib/ensure-user-rfid-column';
import { getClientIp, getLoginLimiters, rateLimitDisabled } from '@/lib/rate-limit';
import { normalizeRfid } from '@/lib/user-rfid';

// POST /api/auth/rfid - Authorize one protected POS action with a staff card.
// Not a login: it answers who approved, and returns no session.
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const code = normalizeRfid(body.rfidCode);
    const purpose = String(body.purpose || 'POS authorization').slice(0, 100);
    if (!code) return NextResponse.json({ error: 'RFID card number is required' }, { status: 400 });

    // Its own key, so unknown cards never lock out username/password logins.
    const limiter = getLoginLimiters().perIp;
    const ip = getClientIp(request.headers) ?? 'local';
    const key = `rfid|${ip}`;
    const limitingOn = !rateLimitDisabled();
    if (limitingOn) {
      const budget = limiter.peek(key);
      if (!budget.allowed) {
        return NextResponse.json(
          { error: `Too many unrecognized cards. Try again in ${Math.ceil(budget.retryAfterSec / 60)} minute(s), or use username and password.` },
          { status: 429, headers: { 'Retry-After': String(budget.retryAfterSec) } },
        );
      }
    }

    await ensureUserRfidColumn();
    const [user] = (await query(
      `SELECT uid, username, display_name AS displayName, user_type AS userType, disabled
         FROM users WHERE rfid_code = ? LIMIT 1`,
      [code],
    )) as any[];

    // The card number is a credential: it is never written to the audit log.
    const refuse = async (why: string, error: string, status: number) => {
      await writeAudit({
        action: 'RFID_AUTH_FAILED', module: 'POS', actorId: user?.uid, actorName: 'Unknown card',
        description: `RFID card refused for "${purpose}" (${why}) from ${ip}`,
      });
      return NextResponse.json({ error }, { status });
    };

    if (!user) {
      if (limitingOn) limiter.record(key);
      return await refuse('unregistered card', 'RFID card not recognized. To use a username, enter the password too.', 401);
    }
    if (user.disabled) return await refuse('account disabled', 'Account is disabled', 403);

    const permissions = (await query(
      `SELECT utp.permission
         FROM user_types ut
         JOIN user_type_permissions utp ON utp.user_type_id = ut.id
        WHERE ut.name = ?`,
      [user.userType],
    )) as any[];
    if (!canApprove(user.userType, permissions.map((p) => p.permission))) {
      return await refuse('no permission', 'You do not have permission to perform this action.', 403);
    }

    await writeAudit({
      action: 'RFID_AUTH', module: 'POS', actorId: user.uid,
      description: `Approved "${purpose}" by RFID card from ${ip}`,
    });
    return NextResponse.json({ uid: user.uid, displayName: user.displayName || user.username });
  } catch (error) {
    console.error('RFID authorization error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
