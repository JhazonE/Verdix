'use client';

import { type BusinessProfile, type Product, type PurchaseOrder } from '@/lib/types';
import { PoHeaderInfo } from './po-header-info';
import { PoItemsTable } from './po-items-table';
import { PoSummary } from './po-summary';

// The purchase order "paper". Both the View dialog's on-screen preview and the
// Print button render THIS component, so what prints is what was previewed.
// (Printing used to hand-build its own HTML with a different layout, and the
// two drifted apart.)
export function PoDocument({
  order,
  profile,
  products,
}: {
  order: PurchaseOrder;
  profile: BusinessProfile | null | undefined;
  products: Product[];
}) {
  return (
    <>
      <PoHeaderInfo order={order} profile={profile} />
      <PoItemsTable order={order} products={products} />
      <PoSummary order={order} />
    </>
  );
}
