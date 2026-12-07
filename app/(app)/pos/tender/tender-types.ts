import type { SaleItem } from '../pos-content/pos-types';
import type { Customer, SystemSettings } from '@/lib/types';
import type { BuyerDetails } from '@/lib/buyer';

export interface TenderDialogProps {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  paymentMethod: string;
  totalDue: number;
  items: SaleItem[];
  customer: Customer | null;
  currentUser: any;
  onSuccess: (paymentMethod: string, amount: number) => void;
  shiftId: string | null;
  terminalId: string;
  terminalMin?: string;
  terminalSerialNumber?: string;
  terminalPermitNo?: string;
  terminalAccreditationNo?: string;
  terminalPermitDateIssued?: string;
  terminalName?: string;
  isTrainingMode?: boolean;
  paymentMethods: { id: string; name: string; isReferenceRequired?: boolean; pointsAmount?: number; currencyEquivalent?: number }[];
  printMode: 'browser' | 'escpos' | 'usb' | 'native';
  settings?: SystemSettings | null;
  onTriggerCustomerSelection?: () => void;
  onCheckoutComplete?: (change: number, siNumber: string) => void;
}

export type ViewType = 'tender' | 'receipt' | 'change' | 'print_prompt';

export interface Payment {
  id: string;
  method: string;
  amount: number;
  reference?: string;
}

export interface CompletedSale {
  items: SaleItem[];
  customer: Customer | null;
  buyer?: BuyerDetails;
  totalDue: number;
  change: number;
  paymentMethod: string;
  payments: Payment[];
  orderNumber: string;
  siNumber?: string;
  birOrNumber?: string;
  amountTendered: number;
  transactionDate: Date;
  cashierName: string;
  pointsEarned: number;
  pointsUsedCount: number;
  pointsUsedValue: number;
  pointsBalance: number;
  terminalMin?: string;
  terminalSerialNumber?: string;
  terminalPermitNo?: string;
  terminalAccreditationNo?: string;
  terminalPermitDateIssued?: string;
  terminalName?: string;
  isTrainingMode?: boolean;
  /** Charge sales only: 'YYYY-MM-DD' from the customer's payment terms. */
  dueDate?: string;
  taxBreakdown: {
    vatableSales: number;
    vatAmount: number;
    vatExemptSales: number;
    zeroRatedSales: number;
    nonVatSales: number;
  };
}
