import { NextRequest, NextResponse } from 'next/server';
import { MySqlStockCountRepository } from '../../../../../../src/infrastructure/repositories/MySqlStockCountRepository';
import { CompleteStockCountUseCase } from '../../../../../../src/core/inventory/application/CompleteStockCountUseCase';
import { checkApprovalRequired, submitToApprovalQueue } from '../../../../../../lib/approvals';
import { query } from '../../../../../../lib/mysql';
import { assertWholePackageQuantities } from '../../../../../../lib/package-components-db';
import { isPackageRefusal } from '../../../../../../lib/package-components';

// Initialize dependencies
const stockCountRepository = new MySqlStockCountRepository();
const completeStockCountUseCase = new CompleteStockCountUseCase(stockCountRepository);

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = await request.json();
    const { completedBy } = body;

    // A fractional counted figure for a package is refused here, before it can
    // be queued for approval (the use case refuses it again at completion).
    const countedRows: any = await query(
      'SELECT product_id, counted_quantity FROM stock_count_items WHERE stock_count_id = ? AND counted_quantity IS NOT NULL',
      [id]
    );
    await assertWholePackageQuantities(
      countedRows.map((r: any) => ({ productId: r.product_id, quantity: Number(r.counted_quantity) }))
    );

    // Check if multi-level approval is required
    const isApprovalRequired = await checkApprovalRequired('STOCK_COUNT');

    if (isApprovalRequired) {
      // Fetch some details for enrichment
      const countRes: any = await query(`
        SELECT sc.name, w.name as warehouseName, sl.name as shelfName
        FROM stock_counts sc
        LEFT JOIN warehouses w ON sc.warehouse_id = w.id
        LEFT JOIN shelf_locations sl ON sc.shelf_location_id = sl.id
        WHERE sc.id = ?
      `, [id]);
      const countName = countRes[0]?.name || 'Unknown Count';
      const warehouseName = countRes[0]?.warehouseName || 'All Warehouses';
      const shelfName = countRes[0]?.shelfName || 'All Shelves';

      // Fetch all items for the approval record
      const itemsSql = `
        SELECT sci.*, p.name as productName, COALESCE(su.barcode, p.barcode) as productBarcode, p.cost as product_cost
        FROM stock_count_items sci
        JOIN products p ON sci.product_id = p.id
        LEFT JOIN product_selling_units su ON su.product_id = p.id AND su.is_base = 1
        WHERE sci.stock_count_id = ?
        ORDER BY p.name ASC
      `;
      const varianceItems = await query(itemsSql, [id]);

      const approvalData = {
        stockCountId: id,
        name: countName,
        warehouseName,
        shelfName,
        items: varianceItems,
        completedBy: completedBy || 'system'
      };

      const { queueId, pendingApproval } = await submitToApprovalQueue('STOCK_COUNT', approvalData, completedBy || 'system');
      
      if (pendingApproval) {
        return NextResponse.json({ 
          success: true, 
          pendingApproval: true, 
          queueId,
          message: 'Stock count submitted for multi-level approval' 
        });
      }
    }

    // Direct completion if no approval required or all steps skipped
    await completeStockCountUseCase.execute(id);

    return NextResponse.json({
      success: true,
      message: 'Stock count completed and inventory adjusted successfully',
      timestamp: new Date().toISOString()
    });
  } catch (error: any) {
    console.error('Error completing stock count:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to complete stock count' },
      { status: isPackageRefusal(error) ? 400 : 500 }
    );
  }
}
