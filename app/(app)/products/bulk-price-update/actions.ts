'use server';

import { checkApprovalRequired, submitToApprovalQueue } from '@/lib/approvals';
import { query } from '@/lib/mysql';
import { addProduct } from '@/app/(app)/products/actions';
import {
  applyMatchedItems,
  type PriceUpdateItem, type PriceListRow, type NewProductFromExcel, type PriceListPreviewResult,
} from '@/lib/price-list-import';

export type {
  PriceUpdateItem, PriceListRow, NewProductFromExcel, PriceListPreviewResult,
} from '@/lib/price-list-import';

export interface PriceUpdateResult {
  success: boolean;
  pendingApproval?: boolean;
  queueId?: string | null;
  applied?: number;
  skipped?: { productId: string; productName: string; reason: string }[];
  message?: string;
}

export async function submitPriceUpdateBatch(
  warehouseId: string,
  items: PriceUpdateItem[],
  userId: string,
  isInternalFinalization: boolean = false,
): Promise<PriceUpdateResult> {
  if (!items || items.length === 0) {
    return { success: false, message: 'No products selected.' };
  }

  // Packages never take part. The picker already leaves them out
  // (excludePackages); this is the server-side rule, and it also covers a
  // batch that sat in the approval queue while a product became a package.
  // A package's own cost is NULL by design, so a cost or markup change has
  // nothing to work from, and its price is set on its own form.
  const packageIds = await findPackageIds(items.map((i) => i.productId));
  const packageSkips = items
    .filter((i) => packageIds.has(String(i.productId)))
    .map((i) => ({ productId: i.productId, productName: i.productName, reason: PACKAGE_SKIP_REASON }));
  if (packageSkips.length > 0) {
    items = items.filter((i) => !packageIds.has(String(i.productId)));
    if (items.length === 0) {
      return { success: false, applied: 0, skipped: packageSkips, message: `Nothing to update: ${PACKAGE_SKIP_REASON}` };
    }
  }

  if (!isInternalFinalization) {
    const isApprovalRequired = await checkApprovalRequired('PRICE_UPDATE');
    if (isApprovalRequired) {
      const { queueId, pendingApproval } = await submitToApprovalQueue(
        'PRICE_UPDATE',
        { warehouseId, items },
        userId,
      );
      if (pendingApproval) {
        return {
          success: true,
          pendingApproval: true,
          queueId,
          message: `Price update for ${items.length} product(s) submitted for approval.`,
        };
      }
      // All steps auto-skipped (creator can approve their own step) -> fall through to immediate apply.
    }
  }

  const result = await applyPriceUpdateBatch(items);
  if (packageSkips.length === 0) return result;
  const skipped = [...packageSkips, ...(result.skipped ?? [])];
  return {
    ...result,
    skipped,
    message: `${result.message ?? ''} ${packageSkips.length} package product(s) left out — packages are priced on their own form.`.trim(),
  };
}

const PACKAGE_SKIP_REASON = 'Package products are priced on their own form.';

/** The subset of `productIds` that are package products. One query. */
async function findPackageIds(productIds: string[]): Promise<Set<string>> {
  const ids = Array.from(new Set(productIds.map(String)));
  if (ids.length === 0) return new Set();
  const rows: any = await query(`SELECT id FROM products WHERE id IN (?) AND type = 'package'`, [ids]);
  return new Set((rows ?? []).map((r: any) => String(r.id)));
}

async function applyPriceUpdateBatch(items: PriceUpdateItem[]): Promise<PriceUpdateResult> {
  const { applied, skipped, error } = await applyMatchedItems(items);
  if (error) {
    // A chunk threw mid-run: the chunks before it already committed real
    // price/cost changes, so `applied` here is real and must be reported —
    // never silently rolled into a "success" count, and never hidden behind
    // a bare failure message either.
    return {
      success: false,
      applied,
      skipped,
      message: `Updated ${applied} product(s) before stopping.${skipped.length ? ` ${skipped.length} skipped.` : ''} Stopped early: ${error}`,
    };
  }
  return {
    success: true,
    applied,
    skipped,
    message: `Updated ${applied} product(s).${skipped.length ? ` ${skipped.length} skipped.` : ''}`,
  };
}

export interface CreateProductsResult {
  created: number;
  pendingApproval: number;
  failed: { row: NewProductFromExcel; reason: string }[];
}

// The drawer path keeps per-row addProduct() so each new product still routes
// through PRODUCT_CREATE approvals. The bulk Excel route uses
// insertNewProducts() instead, which is why it refuses to run while product
// approvals are on.
export async function createProductsFromExcel(
  warehouseId: string,
  rows: NewProductFromExcel[],
  userId: string,
): Promise<CreateProductsResult> {
  let created = 0;
  let pendingApproval = 0;
  const failed: CreateProductsResult['failed'] = [];

  for (const row of rows) {
    try {
      const result = await addProduct({
        name: row.name,
        brand: row.brand,
        sku: row.barcode,
        barcode: row.barcode,
        description: row.name,
        category: row.category,
        warehouse: warehouseId,
        unitOfMeasure: row.unitOfMeasure,
        stock: 0,
        reorderPoint: 0,
        price: row.price,
        cost: row.cost,
      } as any, userId);

      if (!result.success) {
        failed.push({ row, reason: (result as any).message || 'Failed to create product' });
      } else if ((result as any).pendingApproval) {
        pendingApproval++;
      } else {
        created++;
      }
    } catch (error: any) {
      failed.push({ row, reason: error.message || 'Failed to create product' });
    }
  }

  return { created, pendingApproval, failed };
}
