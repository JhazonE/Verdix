import type { CreditSlipData } from '../credit-slip-generator';
import type { ExchangeSlipData } from '../exchange-slip-generator';

// The day's documents, each shaped as the input its printer generator takes.

export type EJCredit =
  | { kind: 'credit'; at: Date; data: CreditSlipData }
  | { kind: 'exchange'; at: Date; data: ExchangeSlipData };

export interface EJInvoice {
  /** ReceiptGenerator.generateReceipt input, as the invoice was issued. */
  details: any;
  voided: boolean;
}

export interface EJXReading {
  /** XReadingGenerator.generate input. */
  data: any;
  /** Filed before full snapshots were kept: some figures were never stored. */
  partial: boolean;
}

export interface EJournalData {
  /** The business heading and paper size, shaped like GET /api/pos-settings. */
  settings: any;
  salesInvoices: EJInvoice[];
  voided: any[];
  merchandiseCredits: EJCredit[];
  xReadings: EJXReading[];
  zReadings: any[];
}
