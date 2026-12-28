import { NextRequest, NextResponse } from 'next/server';
import { query } from '../../../lib/mysql';
import { getHighestIssued, getLatestPurchaseOrderNumber, getReferenceOverview } from '../../../lib/next-references';
import { COUNTER_FIELDS, formatReference, parseReference, type CounterField } from '../../../lib/reference-format';

// Helper function to ensure transaction_references table exists
async function ensureTransactionReferencesTable() {
  try {
    const createTableSQL = `
      CREATE TABLE IF NOT EXISTS transaction_references (
        id INT PRIMARY KEY AUTO_INCREMENT,
        sales_order VARCHAR(50),
        purchase_order VARCHAR(50),
        sales_delivery VARCHAR(50),
        payment_to_supplier VARCHAR(50),
        sales_invoice VARCHAR(50),
        customer_payment VARCHAR(50),
        delivery_receipt VARCHAR(50),
        stock_adjustment VARCHAR(50),
        sales_hold VARCHAR(50),
        receipt_number VARCHAR(100) DEFAULT '00000001',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `;
    
    await query(createTableSQL);

    // Check if there's any data, if not insert default row
    const checkData = await query('SELECT COUNT(*) as count FROM transaction_references');
    if (checkData[0].count === 0) {
      await query(`
        INSERT INTO transaction_references (
          sales_order, purchase_order, sales_delivery, payment_to_supplier,
          sales_invoice, customer_payment, delivery_receipt, stock_adjustment, sales_hold,
          receipt_number
        ) VALUES ('2944', '53', '2832', '34', '2974', '63', '1', '106', '5', '00000001')
      `);
    }
  } catch (error) {
    console.error('Error ensuring transaction_references table:', error);
    throw error;
  }
}

// GET endpoint to fetch transaction references
export async function GET(request: NextRequest) {
  try {
    await ensureTransactionReferencesTable();

    return NextResponse.json({
      success: true,
      data: await getReferenceOverview(),
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error('Error fetching transaction references:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to fetch transaction references' },
      { status: 500 }
    );
  }
}

// POST endpoint to update transaction references
export async function POST(request: NextRequest) {
  try {
    await ensureTransactionReferencesTable();

    const body = await request.json();

    // Write only the fields sent. These are live counters that sales advance
    // concurrently, so rewriting an unchanged one would rewind it and reissue
    // used numbers. receipt_number is internal (getNextReceiptNumber) and is
    // never written here.
    const updates: { column: string; value: string }[] = [];
    for (const field of Object.keys(COUNTER_FIELDS) as CounterField[]) {
      if (body[field] === undefined) continue;
      const { column, prefix } = COUNTER_FIELDS[field];

      const next = parseReference(prefix, body[field]);
      if (!next) {
        return NextResponse.json(
          { success: false, error: `Enter a number like ${formatReference(prefix, 1001)}.` },
          { status: 400 }
        );
      }

      const lastUsed = field === 'purchaseOrder' ? await getLatestPurchaseOrderNumber() : await getHighestIssued(field);
      if (next <= lastUsed) {
        return NextResponse.json(
          { success: false, error: `${formatReference(prefix, next)} must be higher than the last used ${formatReference(prefix, lastUsed)}.` },
          { status: 400 }
        );
      }

      // The counter holds the last number issued, so step back one.
      updates.push({ column, value: String(next - 1) });
    }

    if (updates.length > 0) {
      await query(
        `UPDATE transaction_references SET ${updates.map(({ column }) => `${column} = ?`).join(', ')} WHERE id = 1`,
        updates.map(({ value }) => value)
      );
    }

    return NextResponse.json({
      success: true,
      message: 'Transaction references updated successfully',
      timestamp: new Date().toISOString()
    });
  } catch (error: any) {
    console.error('Error updating transaction references:', error);

    return NextResponse.json(
      { success: false, error: 'Failed to update transaction references' },
      { status: 500 }
    );
  }
}
