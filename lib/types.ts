import type { BuyerDetails } from './buyer';

/**
 * One price-level override attached to a selling unit.
 *
 * `minQuantity` is the quantity tier this price applies from (>=), counted in
 * the OWNING unit's terms — a tier of 3 on a Case means three cases, not 180
 * pieces. Absent or 0 means no tier, so the override applies from quantity 1.
 * `lib/pricing.ts` is the only place that interprets it.
 */
export interface ProductPriceLevelOverride {
  levelId: string;
  price: number;
  minQuantity?: number;
}

export interface Product {
  id: string;
  name: string;
  description: string;
  additionalDescription?: string;
  category: string;
  brand: string;
  department?: string;
  subcategory?: string;
  supplier?: string;
  supplierName?: string;
  stock: number;
  reorderPoint: number;
  avgDailySales: number;
  price: number;
  cost?: number;
  sku: string;
  barcode?: string;
  imageUrl: string;
  imageHint: string;
  unitOfMeasure: string;
  vatStatus?: string;
  availability?: string;
  taxType?: 'VAT' | 'NON_VAT' | 'ZERO_RATED' | 'VAT_EXEMPT';
  earnsPoints?: boolean;
  expirationDate?: string;
  isPerishable?: boolean;
  type?: 'standard' | 'service' | 'package';
  /**
   * Package products only: the recipe. `stock` on a package is what can be
   * sold right now = packageWrappedStock + packageDerivedStock.
   */
  packageComponents?: Array<{
    componentProductId: string;
    componentName: string;
    sellingUnitId: string;
    sellingUnitName: string;
    factor: number;
    quantity: number;
  }>;
  /** Package products only: name of the component that blocks a sale, or null. */
  packageBlockedBy?: string | null;
  /** Package products only: assembled (pre-wrapped) packages on hand — products.stock as stored. */
  packageWrappedStock?: number;
  /** Package products only: whole packages the components can still make. */
  packageDerivedStock?: number;
  /** Package products only: Σ current component cost per package, or null when any is unknown. */
  packageCost?: number | null;

  // Accounting
  incomeAccount?: string;
  expenseAccount?: string;

  // Warehouse
  warehouse?: string;
  warehouseName?: string;
  warehouseId?: string;

  // Shelf Location
  shelfLocationId?: string | null; // @deprecated: Use shelfLocationIds
  shelfLocationIds?: string[];
  shelfLocationName?: string | null; // @deprecated: Use shelfLocationNames
  shelfLocationNames?: string | null;
  shelfQuantities?: Record<string, number>;

  conversionFactor?: number;
  /** Per-product markup override. null = inherit from category/brand/supplier. */
  markupPercentage?: number | null;

  // Conversion factors for different units
  conversionFactors?: { unit: string; factor: number }[];
  /** Every way this product is sold, including the base unit (factor 1, is_base). */
  sellingUnits?: {
    id?: string;
    name: string;
    factor: number;
    barcode?: string;
    cost?: number;
    price: number;
    isBase?: boolean;
    /**
     * This unit's own price-level overrides — never another unit's. A row may
     * carry a `minQuantity` tier, counted in THIS unit's terms.
     */
    priceLevels?: ProductPriceLevelOverride[];
  }[];

  // Timestamps
  createdAt?: string;
  updatedAt?: string;

  // Price Levels — the BASE unit's overrides, for callers that still read
  // them off the product rather than off its selling units.
  priceLevels?: ProductPriceLevelOverride[];

  // Supplier Mapping
  primarySupplierRop?: number;
  mappings?: SupplierProductMapping[];

  // Approval status
  hasPendingApproval?: boolean;
}


export interface PriceLevel {
  id: string;
  name: string;
  description?: string;
  isDefault: boolean;
  calculationBase?: 'retail' | 'cost';
  adjustmentType?: 'percentage' | 'fixed'; // 'percentage' (default) or 'fixed' peso amount
  percentageAdjustment?: number; // a percent when adjustmentType is 'percentage', a peso amount when 'fixed'
  createdAt?: string;
  updatedAt?: string;
}

export interface Customer {
  id: string;
  name: string;
  contactNumber: string;
  active?: boolean;
  salesPerson?: string;
  salesArea?: string;
  salesGroup?: string;
  loyaltyPoints?: number;
  paymentTerms?: string;
  address?: string;
  billingAddress?: string;
  discount?: number;
  creditLimit?: number;
  priceLevelId?: string;
  tin?: string;
  businessStyle?: string;
}

export interface Supplier {
  id: string;
  name: string;
  contactNumber: string;
  telephone?: string;
  mobilePhone?: string;
  email?: string;
  address?: string;
  company?: string;
  tin?: string;
  paymentTerms?: string;
  markupPercentage?: number;
  orderSchedule?: string;
}

export interface SaleItem {
  product: Product;
  quantity: number;
  /** Total originally sold (before any returns). */
  originalQuantity?: number;
  /** Quantity already returned on this sale. */
  returnedQuantity?: number;
  price: number;
  discount?: number;
  /** As filed (POS recent sales only); see lib/line-money.ts. `vatExemption` is for the originally sold quantity. */
  vatExemption?: number;
  discountPercentage?: number;
  discountType?: string;
  discountIdNumber?: string;
  discountHolderName?: string;
  taxType?: 'VAT' | 'NON_VAT' | 'ZERO_RATED' | 'VAT_EXEMPT';
  sellingUnitId?: string;
  sellingUnitName?: string;
  sellingUnitFactor?: number;
  /** Whether this line charged 12% VAT (Backoffice sales invoices only). */
  vatable?: boolean;
  /**
   * What returning this line refunds (POS recent sales only): the amount it
   * charged, net of earlier returns. `price` is the pre-discount shelf price
   * and must not be used as a refund value. See lib/pos/refund-amount.ts.
   */
  refundBasis?: import('./pos/refund-amount').RefundBasis;
}

export interface Sale {
  id: string;
  customer: Customer;
  /** Who the sales invoice was issued to, when filed with the sale. */
  buyer?: BuyerDetails;
  invoiceDate?: string;
  date?: string;
  dueDate?: string;
  orderDate?: string;
  deliveryDate?: string;
  reference?: string;
  transactionSource?: 'POS' | 'Backoffice';
  deliveryAddress?: string;
  salesPerson?: string;
  salesPersonId?: string;
  items: SaleItem[];
  total: number;
  /** 12% VAT summed across vatable lines (Backoffice sales invoices only). Already included in `total`. */
  vatAmount?: number;
  formattedTotal?: string;
  amountPaid?: number;
  balance?: number;
  paymentMethod: string;
  status: 'Paid' | 'Partially Paid' | 'Pending' | 'Failed' | 'Shipped' | 'Delivered' | 'Returned' | 'Voided' | 'To Deliver' | 'Fully Delivered' | 'Invoiced' | 'Cancelled';
  orderNumber?: number;
  siNumber?: number | string;
  birOrNumber?: string;
  notes?: string;
  shipping?: number;
  payments?: { method: string; amount: number; reference?: string }[];
  pointsEarned?: number;
  receiptNo?: string;
  amountTendered?: number;
  change?: number;
  cashierName?: string;
  terminalMin?: string;
  terminalSerialNumber?: string;
  terminalPermitNo?: string;
  terminalAccreditationNo?: string;
  terminalPermitDateIssued?: string;
  pointsUsedCount?: number;
  pointsBalance?: number;
  paymentReference?: string;
  hasInvoice?: boolean;
}

export interface PurchaseOrder {
  id: string;
  supplierId: string;
  supplierName: string;
  date: string;
  items: {
    /** The PO line's own database row id (purchase_order_items.id). Present for orders
     * fetched from the API; absent only for transient/newly-built objects that haven't
     * round-tripped through the API yet. This is the line's true identity — two lines for
     * the same product (e.g. a Piece line and a Case line) share a productId but never an id. */
    id?: string;
    productId: string;
    productName: string;
    quantity: number;
    cost: number;
    sellingPrice?: number;
    discount?: number;
    discountType?: 'amount' | 'percentage';
    vatSubject?: boolean;
    expirationDate?: string;
    barcode?: string;
    productBarcode?: string;
    sku?: string;
    productSku?: string;
    name?: string;
    currentStock?: number;
    // Landed cost fields (calculated, not stored)
    landedCostPerUnit?: number;
    shippingAllocation?: number;
    landedCostTotal?: number;
    /** Selling unit this line was ordered/received in, snapshotted at order time. Absent/1 means base unit. */
    sellingUnitId?: string;
    sellingUnitName?: string;
    sellingUnitFactor?: number;
  }[];
  total: number;
  paymentMethod: string;
  status: string;
  // New tracking fields
  orderedBy?: string;
  shippingFee?: number;
  vatAmount?: number;
  deliveryDate?: string; // or Date
  receivedTotal?: number;
  referenceNumber?: string;
  grandTotal?: number;
  paidAmount: number;
}

export interface BadOrder {
  id: string;
  purchaseOrderId: string;
  supplierId: string;
  supplierName: string;
  reportedBy?: string;
  reportDate: string;
  status: 'Reported' | 'Return Requested' | 'Replaced' | 'Credited' | 'Resolved';
  totalAffectedValue: number;
  notes?: string;
  resolutionNotes?: string;
  items: BadOrderItem[];
  createdAt?: string;
  updatedAt?: string;
}

export interface BadOrderItem {
  id: string;
  badOrderId: string;
  productId: string;
  productName: string;
  quantity: number;
  cost: number;
  reason: 'Damaged' | 'Defective' | 'Expired' | 'Wrong Item' | 'Missing' | 'Other';
  description?: string;
  createdAt?: string;
}


export interface Category {
  id: string;
  name: string;
  markupPercentage?: number;
  productCount?: number;
}

export interface Department {
  id: string;
  name: string;
  markupPercentage?: number;
}

export interface Brand {
  id: string;
  name: string;
  markupPercentage?: number;
}

export interface PaymentMethod {
  id: string;
  name: string;
  isReferenceRequired?: boolean;
  pointsAmount?: number;
  currencyEquivalent?: number;
}

export interface Warehouse {
  id: string;
  name: string;
  location?: string;
  isActive?: boolean;
  /** The store's main warehouse — what the product lists default to showing. */
  isMain?: boolean;
  createdAt?: string;
}

export interface ShelfLocation {
  id: string;
  name: string;
  description?: string;
  isActive: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface SalesPerson {
  id: string;
  name: string;
  contactNumber?: string;
  isActive?: boolean;
  createdAt?: string;
}

export interface StockAdjustment {
  id: string;
  productId: string;
  productName?: string;
  product?: Product;
  quantity: number;
  reason: string;
  date: string;
  newStock: number;
  status: 'Pending' | 'Approved' | 'Rejected' | 'Completed';
  /**
   * The bulk batch this adjustment was submitted in, so a reprint can produce
   * the whole transaction rather than this one line. Null for single-item
   * adjustments and for rows written before migration 141.
   */
  batchId?: string | null;
}

export interface Order {
  id: string;
  customerId: string;
  orderDate: string;
  status: 'Pending' | 'Shipped' | 'Delivered' | 'Canceled';
  total: number;
  items: {
    productId: string;
    productName: string;
    quantity: number;
    price: number;
  }[];
}

export interface SerialNumber {
  id: string; // The serial number itself
  productId: string;
  status: 'In Stock' | 'Sold' | 'Returned';
  dateAdded: string;
  saleId?: string;
}

export interface UnitOfMeasure {
  id: string;
  name: string;
  abbreviation: string;
}

export interface Account {
  id: string;
  name: string;
  type: 'income' | 'expense';
  code?: string;
}

export interface StockMovement {
  id: string;
  productId: string;
  productName: string;
  movementType: 'sale' | 'purchase' | 'adjustment' | 'return' | 'transfer';
  quantityChange: number;
  previousStock: number;
  newStock: number;
  referenceId?: string;
  referenceType?: 'sale' | 'purchase' | 'adjustment' | 'return' | 'transfer';
  notes?: string;
  createdAt?: string;
  updatedAt?: string;
}
export interface BusinessProfile {
  businessName: string;
  address: string;
  contactNumber: string;
  email: string;
  tin: string;
  logoPath: string;
}

// POS-specific interfaces
export interface SystemSettings {
  id?: string;
  businessName?: string;
  operatedBy?: string | null;
  address?: string;
  contactNumber?: string;
  tin?: string;
  email?: string;
  vatRegistration?: 'VAT' | 'NON_VAT';
  minNumber?: string | null;
  serialNumber?: string | null;
  logoPath?: string;
  printMode?: 'browser' | 'escpos' | 'usb';
  currencySymbol: string;
  currencyCode: string;
  timezone: string;
  dateFormat: string;
  enableAutomaticMarkup?: boolean;
  defaultMarkupPercentage?: number;
  markupPriority?: string[];
  enablePriceLevelPicker?: boolean;
  enablePriceEditAuth?: boolean;
  priceEditAuthUsername?: string | null;
  priceEditAuthPassword?: string | null;
  enableEditItemAuth?: boolean;
  editItemAuthUsername?: string | null;
  editItemAuthPassword?: string | null;
  enableEditQtyAuth?: boolean;
  editQtyAuthUsername?: string | null;
  editQtyAuthPassword?: string | null;
  enableSuspendAuth?: boolean;
  suspendAuthUsername?: string | null;
  suspendAuthPassword?: string | null;
  enableSuspendedAuth?: boolean;
  suspendedAuthUsername?: string | null;
  suspendedAuthPassword?: string | null;
  enableRecentSalesAuth?: boolean;
  recentSalesAuthUsername?: string | null;
  recentSalesAuthPassword?: string | null;
  enableLineVoidAuth?: boolean;
  lineVoidAuthUsername?: string | null;
  lineVoidAuthPassword?: string | null;
  enableVoidReturnAuth?: boolean;
  voidAuthUsername?: string | null;
  voidAuthPassword?: string | null;
  printTwoReceipts?: boolean;
  enableLargeInvoice?: boolean;
  nativePrinterName?: string;
  paperSize?: '58mm' | '80mm';
  requireAdjustmentConfirmation?: boolean;
  requireTransferConfirmation?: boolean;
  requirePurchaseOrderConfirmation?: boolean;
  requireReceiveConfirmation?: boolean;
  requireBadOrderConfirmation?: boolean;
  requireStockCountApproval?: boolean;
  requireZReadingConfirmation?: boolean;
  enableOverallReadingAuth?: boolean;
  overallReadingAuthUsername?: string | null;
  overallReadingAuthPassword?: string | null;
  enableIdleLogout?: boolean;
  enableShiftSettlement?: boolean;
  readingSaveOnly?: boolean;
  enableCashTransferAuth?: boolean;
  cashTransferAuthUsername?: string | null;
  cashTransferAuthPassword?: string | null;
  enableDiscountAuth?: boolean;
  discountAuthUsername?: string | null;
  discountAuthPassword?: string | null;
  enableXReadingAuth?: boolean;
  xReadingAuthUsername?: string | null;
  xReadingAuthPassword?: string | null;
  enableZReadingAuth?: boolean;
  zReadingAuthUsername?: string | null;
  zReadingAuthPassword?: string | null;
  posMode?: 'default' | 'pharmacy';
  enableQuickAddCustomer?: boolean;
  showCostOnSalesInvoice?: boolean;
  // Large Invoice layout toggles. MySQL returns these as 0/1; NULL/undefined
  // means "show", matching the column default of 1.
  largeInvoiceShowBusinessName?: boolean | number | null;
  largeInvoiceShowCountedItems?: boolean | number | null;
  largeInvoiceShowChange?: boolean | number | null;
  largeInvoiceShowPayment?: boolean | number | null;
  largeInvoiceShowCashier?: boolean | number | null;
  largeInvoiceShowTerminal?: boolean | number | null;
  // 'continuous' | 'letter'; NULL or unknown means continuous.
  largeInvoicePaperSize?: string | null;
  // Inches; DECIMAL arrives as a string. NULL = the paper's default margin.
  largeInvoiceMarginLeft?: number | string | null;
  largeInvoiceMarginRight?: number | string | null;
}

export interface User {
  id: string;
  username: string;
  fullName: string;
  email?: string;
  role: 'admin' | 'cashier' | 'manager';
  isActive: boolean;
  lastLogin?: string;
  createdAt?: string;
  updatedAt?: string;
}


export interface PosTerminal {
  id: string;
  name?: string; // Standard name
  terminalDescription?: string; // Aliased from 'name' in API
  location?: string;
  inventoryLocation?: string; // Aliased from 'location' in API
  ipAddress?: string;
  serialNumber?: string;
  min?: string;
  permitNo?: string;
  printOfficialReceipt?: string; // 'Yes' or 'No'
  orNextReference?: string;
  isActive: boolean;
  zCounter?: number;
  resetCounter?: number;
  lastActive?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface Shift {
  id: string;
  userId: string;
  user?: User;
  terminalId?: string;
  terminal?: PosTerminal;
  startTime: string;
  endTime?: string;
  startingCash: number;
  expectedCash: number;
  actualCash: number;
  cashDifference: number;
  status: 'active' | 'completed' | 'reconciled';
  notes?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface PosTransaction {
  id: string;
  saleId: string;
  shiftId?: string;
  shift?: Shift;
  userId: string;
  user?: User;
  terminalId?: string;
  terminal?: PosTerminal;
  transactionType: 'sale' | 'void' | 'return' | 'refund';
  subtotal: number;
  taxAmount: number;
  discountAmount: number;
  totalAmount: number;
  paymentMethod: string;
  paymentReference?: string;
  customerCount: number;
  transactionTime: string;
  voidReason?: string;
  notes?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface PosTransactionItem {
  id: string;
  posTransactionId: string;
  saleItemId: string;
  productId: string;
  productName: string;
  quantity: number;
  unitPrice: number;
  discountPercentage: number;
  discountAmount: number;
  lineTotal: number;
  createdAt?: string;
}

export interface SupplierProductMapping {
  id: string;
  productId: string;
  supplierId: string;
  supplierName?: string;
  supplierSku?: string;
  supplierLeadTime: number;
  supplierSpecificRop: number;
  supplierCost?: number;
  isPrimary: boolean;
  createdAt?: string;
  updatedAt?: string;
}


export interface TaxRate {
  id: string;
  name: string;
  rate: number;
  description?: string;
  isDefault: boolean;
  createdAt?: string;
  updatedAt?: string;
}


export interface POSSaleItem extends Product {
    quantity: number;
    discount: number;
    name: string;
    discountType?: string;
    discountIdNumber?: string;
    discountHolderName?: string;
    taxType?: 'VAT' | 'NON_VAT' | 'ZERO_RATED' | 'VAT_EXEMPT';
    /** VAT removed as filed; only on lines read back from a saved sale. See lib/line-money.ts. */
    vatExemption?: number;
}

export interface ZReadingData {
  id: string;
  date: string;
  reportDate: Date;
  businessName?: string;
  address?: string;
  grossSales: number;
  returns: number;
  discounts: number;
  netSales: number;
  vatSales: number;
  vatAmount: number;
  vatExempt: number;
  zeroRated: number;
  nonVat: number;
  paymentMethods: Array<{ name: string; amount: number; count?: number }>;
  transactionCount: number;
  startingCash: number;
  cashSales: number;
  cashInDrawer: number;
  /** Cash moved out of the drawer during the period (cash_transfers pickups). */
  cashPickup?: number;
  /** Cash added to the drawer during the period (cash_transfers deposits). */
  cashDeposit?: number;
  /** Counted cash at close (shifts.actual_cash), summed over the period. */
  actualCash?: number;
  /** Counted cash minus expected (shifts.cash_difference): the SHORT/OVER figure. */
  variance?: number;
  cashierName?: string;
  terminalId?: string;
  terminalMin?: string;
  terminalSerialNumber?: string;
  terminalPermitNo?: string;
  terminalAccreditationNo?: string;
  terminalPermitDateIssued?: string;
  minSaleId?: string;
  maxSaleId?: string;
  minSaleOrId?: string;
  maxSaleOrId?: string;
  minVoidId?: string;
  maxVoidId?: string;
  minVoidOrId?: string;
  maxVoidOrId?: string;
  minReturnId?: string;
  maxReturnId?: string;
  minReturnOrId?: string;
  maxReturnOrId?: string;
  previousReading?: number;
  runningTotal?: number;
  voidAmount?: number;
  vatAdjustment?: number;
  /** VAT reversed by the period's returns. */
  vatOnReturns?: number;
  zCounter?: number;
  resetCounter?: number;
  terminalName?: string;
  intervalStartDate?: string | Date;
  discountSummary?: Array<{ type: string; amount: number; count: number; itemCount?: number }>;
  salesAdjustment?: {
    void: { count: number; amount: number };
    return: { count: number; amount: number };
  };
  vatAdjustmentDetails?: Array<{ type: string; amount: number; vatAmount: number }>;
  cashierBreakdown?: Array<{ userId: string; cashierName: string; shiftCount: number; transactionCount: number; salesTotal: number }>;
}



/** One cash pickup or deposit as listed on a reading. */
export interface CashTransferLine {
  time: string;
  type: 'deposit' | 'pickup' | string;
  amount: number;
  reason?: string;
  userName?: string;
}

export interface XReadingData {
  id: string;
  date: string;
  reportDate: string;
  shiftStart: string | null;
  shiftEnd: string | null;
  grossSales: number;
  returns: number;
  discounts: number;
  netSales: number;
  vatAmount: number;
  paymentMethods: Array<{ name: string; amount: number; count?: number }>;
  transactionCount: number;
  startingCash: number;
  cashSales: number;
  cashInDrawer: number;
  membershipCash?: number;
  membershipActivationCount?: number;
  membershipRenewalCount?: number;
  cashierName: string;
  cashierId: string;
  terminalId: string;
  shiftStatus: string;
  cashCountId?: string;
  cashDenominations?: Array<{
    amount: number;
    qty: number;
    total: number;
  }>;
  cashDeposit?: number;
  cashPickup?: number;
  /** Merchandise Credit slips held out of cashInDrawer (not exchange legs). */
  merchandiseCreditSlip?: number;
  // Each pickup/deposit behind the cashPickup/cashDeposit totals, oldest first.
  cashTransfers?: CashTransferLine[];
  cashCountTotal?: number;
  overShort?: number;
  readingNumber?: string;
  minSaleId?: string;
  maxSaleId?: string;
  // BIR OR-series counterpart of minSaleId/maxSaleId (Task 8, mirroring Task
  // 7's ZReadingData fields). Goods (si_number) and services (bir_or_number)
  // are independent BIR numbering sequences, so their ranges are kept separate.
  minSaleOrId?: string;
  maxSaleOrId?: string;
  voidAmount?: number;
  refundAmount?: number;
  min?: string;
  sn?: string;
  permitNo?: string;
  accreditationNo?: string;
  businessName?: string;
  operatedBy?: string | null;
  address?: string;
  tin?: string;
  vatRegistration?: 'VAT' | 'NON_VAT';
  contactNumber?: string;
  email?: string;
  zCounter?: number;
  resetCounter?: number;
  terminalName?: string;
}
