import type { Sale } from '@/lib/types';
import { lineMoney } from '@/lib/line-money';
import { toCents } from '@/lib/line-allocation';

export const formatCurrency = (amount: number) =>
  amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function mapSaleToReceiptDetails(sale: Sale) {
  const mappedItems = sale.items.map(item => {
    const gross = item.price * item.quantity;
    const discountPercent = item.discountPercentage
      ?? (gross > 0 ? ((item.discount || 0) / gross) * 100 : 0);
    // Filed for the quantity originally sold; a partly returned line shows the
    // share belonging to what is left. Always a number, so lineMoney uses the
    // filed figure instead of recomputing (0 on sales that removed no VAT).
    const originalQty = item.originalQuantity ?? item.quantity;
    const vatExemption = originalQty > 0
      ? toCents(((item.vatExemption || 0) * item.quantity) / originalQty) / 100
      : 0;
    return {
      ...item.product,
      price: item.price,
      quantity: item.quantity,
      discount: discountPercent,
      name: item.product.name,
      taxType: item.taxType ?? item.product.taxType,
      discountType: item.discountType,
      discountIdNumber: item.discountIdNumber,
      discountHolderName: item.discountHolderName,
      vatExemption,
    };
  });

  const vatableGross = mappedItems.reduce((acc, item) => {
    const netItemTotal = lineMoney(item).net;
    const taxType = item.taxType;
    return taxType === 'VAT' ? acc + netItemTotal : acc;
  }, 0);

  const vatableSales = vatableGross / 1.12;
  const vatAmountResult = vatableGross - vatableSales;

  const vatExemptSales = mappedItems.reduce((acc, item) => {
    const netItemTotal = lineMoney(item).net;
    return item.taxType === 'VAT_EXEMPT' ? acc + netItemTotal : acc;
  }, 0);

  const zeroRatedSales = mappedItems.reduce((acc, item) => {
    const netItemTotal = lineMoney(item).net;
    return item.taxType === 'ZERO_RATED' ? acc + netItemTotal : acc;
  }, 0);

  const nonVatSales = mappedItems.reduce((acc, item) => {
    const netItemTotal = lineMoney(item).net;
    return item.taxType === 'NON_VAT' ? acc + netItemTotal : acc;
  }, 0);

  return {
    items: mappedItems,
    customer: sale.customer,
    buyer: sale.buyer,
    totalDue: sale.total,
    change: sale.change || 0,
    paymentMethod: sale.paymentMethod,
    payments: sale.payments,
    orderNumber: sale.orderNumber ? String(sale.orderNumber) : sale.id,
    siNumber: sale.siNumber ? String(sale.siNumber) : undefined,
    birOrNumber: sale.birOrNumber || undefined,
    amountTendered: sale.amountTendered || sale.total,
    transactionDate: sale.date ? new Date(sale.date) : new Date(),
    cashierName: sale.cashierName || sale.salesPerson,
    pointsEarned: sale.pointsEarned || 0,
    terminalMin: sale.terminalMin,
    terminalSerialNumber: sale.terminalSerialNumber,
    terminalPermitNo: sale.terminalPermitNo,
    terminalAccreditationNo: sale.terminalAccreditationNo,
    terminalPermitDateIssued: sale.terminalPermitDateIssued,
    pointsUsedCount: sale.pointsUsedCount || 0,
    pointsBalance: sale.pointsBalance ?? 0,
    paymentReference: sale.paymentReference,
    dueDate: sale.dueDate,
    taxBreakdown: {
      vatableSales,
      vatAmount: vatAmountResult,
      vatExemptSales,
      zeroRatedSales,
      nonVatSales
    }
  };
}
