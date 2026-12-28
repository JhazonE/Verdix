import { SaleRepository } from '../domain/ISaleRepository';
import { SaleEntity, SaleItemEntity } from '../domain/Sale';
import { InventorySyncService } from '../../../infrastructure/services/InventorySyncService';
import { getNextReference, getNextReceiptNumber, query } from '../../../../lib/mysql';
import {
  SHIPPING_PRODUCT_ID,
  SHIPPING_PRODUCT_NAME,
  ensureShippingProduct,
  shippingAmount,
} from '../../../../lib/shipping-line';
import { PoolConnection } from 'mysql2/promise';
import { deductFromBatches, getBatchCostingSettings } from '../../../../lib/batch-deduction';
import { baseQuantity } from '../../../../lib/selling-units';
import { resolveCostAtSale } from '../../../../lib/selling-unit-cost';
import { recordInvoiceServiceCosts } from '../../../../lib/invoice-service-cost';
import { resolveInitialSettlement } from '../../../../lib/invoice-payment';
import { ensurePaymentAllocationsTable } from '../../../../lib/invoice-payment-db';
import { nextPaymentReference } from '../../../../lib/payment-reference';
import { assertNoPackages } from '../../../../lib/package-components-db';
import { PACKAGE_SALES_REFUSAL } from '../../../../lib/package-components';

const VAT_RATE = 0.12;

export interface CreateSaleRequest {
  customer: { id: string; name: string };
  invoiceDate: string;
  dueDate?: string;
  reference?: string;
  paymentMethod: string;
  paymentReference?: string;
  status: any;
  notes?: string;
  items: any[];
  shipping?: number;
}

export class CreateSaleUseCase {
  constructor(
    private saleRepository: SaleRepository,
    private inventoryService: InventorySyncService
  ) {}

  async execute(request: CreateSaleRequest): Promise<string> {
    // Packages are sold from the POS only. Refused before any SI/OR number is allocated.
    await assertNoPackages(
      request.items.map((item) => item.product?.id).filter(Boolean),
      PACKAGE_SALES_REFUSAL,
    );

    const saleId = `inv_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

    // Shipping is billed as a "Shipping Fee" item line, not the header field,
    // so reports that sum invoice lines include it. Not VATable, so the total
    // is unchanged. See lib/shipping-line.ts.
    const shippingFee = shippingAmount(request.shipping);
    if (shippingFee > 0) {
      await ensureShippingProduct({ query });
      request = {
        ...request,
        shipping: 0,
        items: [
          ...request.items,
          {
            product: { id: SHIPPING_PRODUCT_ID, name: SHIPPING_PRODUCT_NAME },
            quantity: 1,
            price: shippingFee,
            vatable: false,
          },
        ],
      };
    }

    // Prices are VAT-exclusive here — a VATable line adds 12% on top rather
    // than having VAT backed out of an inclusive price the way POS does.
    // `item.vatable` is the per-line checkbox from the form: it defaults
    // from the product's own vatStatus but staff can override it per line,
    // so the charge follows the submitted flag, not a re-derived status.
    let itemsTotal = 0;
    let vatAmount = 0;
    for (const item of request.items) {
      const lineTotal = item.price * item.quantity;
      itemsTotal += lineTotal;
      if (item.vatable) vatAmount += lineTotal * VAT_RATE;
    }
    const shipping = Number(request.shipping) > 0 ? Number(request.shipping) : 0;
    const total = itemsTotal + vatAmount + shipping;

    // Generate reference if needed
    let finalReference = request.reference;
    if (!finalReference || finalReference.trim() === '') {
      const nextVal = await getNextReference('sales_invoice');
      finalReference = `INV-${nextVal.toString().padStart(6, '0')}`;
    }

    const receiptNumber = await getNextReceiptNumber();

    // Cash / GCash / PayPal are paid on the spot, so the invoice is created
    // Paid (amount_paid = total). Charge is credit and stays Pending. Doing
    // this HERE, not in the form, means every caller gets it, and the browser
    // cannot claim a status the payment method does not support.
    const settlement = resolveInitialSettlement(request.paymentMethod, total, request.status);
    // Paid on the spot means due on the spot: a stale future due date typed
    // before the method was changed would otherwise sit on a settled invoice.
    const dueDate = settlement.paidNow ? request.invoiceDate : request.dueDate;
    const hasAccount = Boolean(request.customer?.id) && request.customer.id !== 'walk-in';
    if (settlement.paidNow && hasAccount) await ensurePaymentAllocationsTable();

    const saleEntity: SaleEntity = {
      id: saleId,
      customerId: request.customer.id,
      reference: finalReference,
      receiptNumber,
      invoiceDate: request.invoiceDate,
      dueDate,
      total,
      amountPaid: settlement.amountPaid,
      vatAmount,
      shipping,
      paymentMethod: request.paymentMethod,
      paymentReference: request.paymentReference,
      status: settlement.status as SaleEntity['status'],
      transactionSource: 'Backoffice',
      notes: request.notes,
      items: request.items.map((item, index) => ({
        id: `${saleId}_item_${index + 1}`,
        saleId: saleId,
        productId: item.product.id,
        productName: item.product.name,
        quantity: item.quantity,
        price: item.price,
        sellingUnitId: item.sellingUnitId ?? null,
        sellingUnitName: item.sellingUnitName ?? null,
        sellingUnitFactor: item.sellingUnitFactor ?? null,
        vatable: Boolean(item.vatable),
      }))
    };

    // Execute within repository transaction
    await this.saleRepository.saveWithTransaction(saleEntity, async (connection: PoolConnection) => {
      // Get batch costing settings
      const { oversellBlock } = await getBatchCostingSettings(connection);

      // 0. A sale paid on the spot also records the PAYMENT, the same way
      // Record Payment does: a customer_payments row plus the allocation that
      // ties it to this invoice. Marking the invoice Paid without them would
      // leave the statement of account showing the invoice as a debit with no
      // payment against it, and a later void could not tell the customer's
      // real money (refundable) from credit they had merely spent.
      // Walk-in sales have no account to record against, so only the status
      // and amount_paid carry the settlement.
      if (settlement.paidNow && hasAccount) {
        const paymentId = `pay_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
        // Reference is auto-allocated, never the typed one: that is the
        // GCash/PayPal transaction number, kept on the invoice itself, and a
        // duplicate in the UNIQUE payment index must not fail the whole sale.
        await nextPaymentReference(connection, null, async (ref) => {
          await connection.query(
            `INSERT INTO customer_payments (
               id, customer_id, payment_type, payment_date, amount, reference, note, created_at, updated_at
             ) VALUES (?, ?, ?, NOW(), ?, ?, ?, NOW(), NOW())`,
            [
              paymentId,
              request.customer.id,
              request.paymentMethod,
              total,
              ref,
              `Payment for Invoice #${finalReference}. Paid on issue (${request.paymentMethod})${request.paymentReference ? ` — ref ${request.paymentReference}` : ''}.`,
            ]
          );
        });
        await connection.query(
          `INSERT INTO payment_allocations (id, payment_id, invoice_id, amount_allocated) VALUES (?, ?, ?, ?)`,
          [`pa_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`, paymentId, saleId, total]
        );
      }

      // Services (the Shipping Fee line among them) sell without stock: no
      // availability check, no FIFO batch, no stock movement. See
      // lib/product-type.ts.
      const ids = Array.from(new Set(request.items.map((item) => item.product.id)));
      const [serviceRows]: any = await connection.query(
        "SELECT id FROM products WHERE id IN (?) AND type = 'service'",
        [ids]
      );
      const serviceIds = new Set<string>((serviceRows || []).map((r: any) => String(r.id)));
      // No batches to cost them from, so their own cost is recorded here.
      if (serviceIds.size > 0) await recordInvoiceServiceCosts(connection, saleId);

      // 1. Check and deduct inventory for each item
      for (let i = 0; i < request.items.length; i++) {
        const item = request.items[i];
        const productId = item.product.id;
        if (serviceIds.has(String(productId))) continue;
        const factor = Number(item.sellingUnitFactor) > 0 ? Number(item.sellingUnitFactor) : 1;
        const qtyInBase = baseQuantity(item.quantity, factor);
        const saleItemId = `${saleId}_item_${i + 1}`;

        await this.inventoryService.checkStockAvailability(productId, qtyInBase, connection);

        // --- BATCH COSTING: FIFO Deduction ---
        const deduction = await deductFromBatches(productId, qtyInBase, oversellBlock, connection);

        // Update the specific sale_item with cost info and batch splits
        await connection.query(
          `UPDATE sales_invoice_items
           SET cost_at_sale = ?, batch_source = ?
           WHERE id = ?`,
          // cost_at_sale is per SELLING unit (price is too) — see lib/cost-of-sale.ts.
          // A non-base unit's typed cost wins; otherwise FIFO × factor, and
          // NULL (never 0) when no cost was on record. See lib/selling-unit-cost.ts.
          [
            await resolveCostAtSale(deduction, factor, item.sellingUnitId, connection),
            JSON.stringify(deduction.splits),
            saleItemId,
          ]
        );
        // --- END BATCH COSTING ---

        await this.inventoryService.deductStockWithFamilySync(
          { productId: productId, quantity: qtyInBase },
          saleId,
          `Sales Invoice: ${finalReference} (Sync from Anchor: ${item.product.name})`,
          connection
        );
      }
    });

    // Handle External Sync (Fire and forget, logic from route.ts)
    this.triggerExternalSync(saleEntity, request.customer, request.items);

    return saleId;
  }

  private async triggerExternalSync(sale: SaleEntity, customer: any, items: any[]) {
    try {
      const { getExternalApiConfig } = await import('../../../../lib/external-api-config');
      const { syncSalesTransaction } = await import('../../../../lib/services/external-accounting-api');
      
      const apiConfig = await getExternalApiConfig();
      if (apiConfig.enabled) {
        const salesData = {
          id: sale.id,
          customer,
          invoiceDate: sale.invoiceDate,
          total: sale.total,
          paymentMethod: sale.paymentMethod,
          paymentReference: sale.paymentReference,
          status: sale.status,
          items,
        };
        
        syncSalesTransaction(sale.id, salesData, apiConfig).catch((err: any) => {
          console.error('Sales sync failed (non-blocking):', err);
        });
      }
    } catch (err) {
      console.error('Error triggering sales sync:', err);
    }
  }
}
