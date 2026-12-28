import { NextRequest, NextResponse } from 'next/server';

import { getNextAdjustmentReference } from '@/lib/next-references';

/**
 * Suggests the next reference number for a bulk stock adjustment or transfer,
 * so the field is never left blank — the reference is what identifies the
 * transaction on a printed slip and in Adjustment History.
 *
 * Format: `ADJ-YYYYMMDD-NNN` (or `TRF-` for a transfer). Date-first so the
 * numbers sort chronologically and a human can read when a slip was raised;
 * the counter restarts each day, which keeps it short.
 *
 * **This is a suggestion, not a reservation.** The number is derived by
 * looking at what already exists, so two terminals asking at the same moment
 * can be handed the same one, and the user can overwrite it freely. That is
 * deliberate: an adjustment reference is an operational convenience, NOT a BIR
 * sequential document number, and must not be confused with one — nothing here
 * may gap-check or enforce uniqueness the way `sales_invoice_number` does.
 * The batch_id written alongside it is what actually identifies the
 * transaction in the database.
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const isTransfer = searchParams.get('type') === 'transfer';

    return NextResponse.json({
      success: true,
      reference: await getNextAdjustmentReference(isTransfer ? 'TRF' : 'ADJ'),
    });
  } catch (error: any) {
    console.error('Failed to build next reference:', error);
    // A missing suggestion must not block an adjustment: the caller leaves the
    // field editable and empty rather than failing the screen.
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to build next reference' },
      { status: 500 }
    );
  }
}
