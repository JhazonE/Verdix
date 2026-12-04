import type { SaleItem, SystemSettings } from '@/lib/types';
import type { TerminalBirFields } from '@/lib/slip-header';

export interface CreditSlipViewProps {
  creditDetails: TerminalBirFields & {
    /** SI number of the invoice returned. */
    originalSiNumber?: string | number | null;
    creditSlipId: string;
    originalSoNumber: string;
    customerName: string;
    date: string;
    expiryDate: string;
    cashierName: string;
    items: SaleItem[];
    totalAmount: number;
  };
  settings?: SystemSettings | null;
}
