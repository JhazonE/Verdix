import { NextResponse } from 'next/server';

import { getNextPurchaseOrderReference } from '@/lib/next-references';

export async function GET() {
  try {
    return NextResponse.json({ success: true, reference: await getNextPurchaseOrderReference() });
  } catch (error) {
    console.error('Failed to build next PO reference:', error);
    return NextResponse.json({ success: false, error: 'Failed to build next PO reference' }, { status: 500 });
  }
}
