import { NextRequest, NextResponse } from 'next/server';
import { withTransaction } from '@/lib/mysql';
import { hash } from 'bcryptjs';
import { ensureUserRfidColumn } from '@/lib/ensure-user-rfid-column';
import { DUPLICATE_RFID_MESSAGE, isDuplicateRfid, normalizeRfid, rfidError } from '@/lib/user-rfid';

// PUT /api/users/[uid] - Update user details and permissions
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ uid: string }> }
) {
  try {
    const { uid } = await params;
    const body = await request.json();
    const { username, password, userType, displayName } = body;

    if (!uid) {
      return NextResponse.json(
        { error: 'User ID is required' },
        { status: 400 }
      );
    }

    // Absent = keep the registered card; null or blank = remove it.
    const changesRfid = body.rfidCode !== undefined;
    const rfidCode = normalizeRfid(body.rfidCode);
    const rfidProblem = rfidCode && rfidError(rfidCode);
    if (rfidProblem) return NextResponse.json({ error: rfidProblem }, { status: 400 });
    if (changesRfid) await ensureUserRfidColumn();

    await withTransaction(async (connection) => {
      // Update user basic info
      let updateFields = ['username = ?', 'display_name = ?', 'user_type = ?'];
      let queryParams = [username, displayName || username.split('@')[0], userType || 'User'];

      if (password) {
        const hashedPassword = await hash(password, 10);
        updateFields.push('password = ?');
        queryParams.push(hashedPassword);
      }

      if (changesRfid) {
        updateFields.push('rfid_code = ?');
        queryParams.push(rfidCode);
      }

      queryParams.push(uid);
      await connection.execute(
        `UPDATE users SET ${updateFields.join(', ')} WHERE uid = ?`,
        queryParams
      );
    });

    return NextResponse.json({
      success: true,
      message: 'User updated successfully',
    });
  } catch (error: any) {
    if (isDuplicateRfid(error)) {
      return NextResponse.json({ error: DUPLICATE_RFID_MESSAGE }, { status: 409 });
    }
    console.error('Error updating user:', error);
    return NextResponse.json(
      { error: error.message || 'Failed to update user' },
      { status: 500 }
    );
  }
}
