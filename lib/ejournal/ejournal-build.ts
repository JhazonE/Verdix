import { ReceiptGenerator } from '../receipt-generator';
import { VoidSlipGenerator } from '../void-slip-generator';
import { CreditSlipGenerator } from '../credit-slip-generator';
import { ExchangeSlipGenerator } from '../exchange-slip-generator';
import { XReadingGenerator } from '../x-reading-generator';
import { ZReadingGenerator } from '../z-reading-generator';
import { pickSupplier } from '../supplier-footer';
import { escposToText } from './escpos-text';
import type { EJournalData } from './types';

export const SEP = '\n\n' + '='.repeat(32) + '\n\n';

export function section(title: string, blocks: string[], emptyLabel: string): string {
  if (blocks.length === 0) return `${title}\n\nNo ${emptyLabel} for this date.\n`;
  return `${title}\n\n${blocks.join(SEP)}\n`;
}

// Notes about a copy sit above it, so the copy itself stays as printed.
const VOIDED_NOTE = '*** THIS INVOICE WAS LATER VOIDED - see the voided file ***';
const PARTIAL_X_NOTE =
  '*** Filed before full X-reading snapshots: withdrawals, denominations\n' +
  '    and short/over were not stored for this reading ***';

/** Renders every document with the printer's own generator, then reads it back as text. */
export function buildFiles(data: EJournalData): Record<string, string> {
  const { settings } = data;
  const cols = settings?.paperSize === '80mm' ? 48 : 32;
  const copy = (bytes: Uint8Array) => escposToText(bytes, cols);
  // The X-reading takes the heading and supplier fields flattened into its data.
  const heading = {
    ...pickSupplier(settings),
    businessName: settings?.businessName,
    operatedBy: settings?.operatedBy,
    address: settings?.address,
    tin: settings?.tin,
    vatRegistration: settings?.vatRegistration,
    contactNumber: settings?.contactNumber,
    email: settings?.email,
  };

  return {
    'sales-invoices': section(
      'SALES INVOICES',
      data.salesInvoices.map(({ details, voided }) => {
        const text = copy(new ReceiptGenerator().generateReceipt(details, settings));
        return voided ? `${VOIDED_NOTE}\n${text}` : text;
      }),
      'sales invoices'
    ),
    'voided': section(
      'VOIDED TRANSACTIONS',
      data.voided.map((sale) => copy(new VoidSlipGenerator().generateVoidSlip(sale, settings))),
      'voided transactions'
    ),
    'merchandise-credits': section(
      'MERCHANDISE CREDITS',
      data.merchandiseCredits.map((c) => copy(
        c.kind === 'credit'
          ? new CreditSlipGenerator().generate(c.data)
          : new ExchangeSlipGenerator().generate(c.data)
      )),
      'merchandise credits'
    ),
    'x-readings': section(
      'X-READINGS',
      data.xReadings.map(({ data: reading, partial }) => {
        const text = copy(new XReadingGenerator().generate(
          { ...reading, ...heading }, settings?.paperSize));
        return partial ? `${PARTIAL_X_NOTE}\n${text}` : text;
      }),
      'X-readings'
    ),
    'z-reading': section(
      'Z-READING',
      data.zReadings.map((reading) => copy(new ZReadingGenerator().generate(reading, settings))),
      'Z-reading'
    ),
  };
}
