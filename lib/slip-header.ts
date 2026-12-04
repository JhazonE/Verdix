/**
 * The heading BIR expects on the sales adjustment slips (void, merchandise
 * credit, exchange), shared by the printed bytes and the browser-print views.
 * Pure and client-safe.
 */
import { getAppName } from './app-name';

/** The terminal that issued a document, as set up under POS Terminals. */
export interface TerminalBirFields {
  terminalMin?: string | null;
  terminalSerialNumber?: string | null;
  terminalAccreditationNo?: string | null;
  terminalPermitNo?: string | null;
}

export function tinLabel(vatRegistration?: string | null): string {
  return vatRegistration === 'NON_VAT' ? 'NON-VAT REG TIN' : 'VAT REG TIN';
}

/** The heading's lines in print order; the first is the business name. */
export function slipHeaderLines(settings: unknown, terminal: TerminalBirFields): string[] {
  const s = (settings ?? {}) as Record<string, string | null | undefined>;
  return [
    s.businessName?.trim() || getAppName().toUpperCase(),
    s.address?.trim() || 'General Merchandise',
    s.contactNumber || '',
    s.tin ? `${tinLabel(s.vatRegistration)}: ${s.tin}` : '',
    // The same fallbacks the sales invoice prints.
    `MIN: ${terminal.terminalMin || s.minNumber || '1234567890'}`,
    `S/N: ${terminal.terminalSerialNumber || s.serialNumber || '0987654321-11'}`,
    terminal.terminalAccreditationNo ? `ACCR NO: ${terminal.terminalAccreditationNo}` : '',
    terminal.terminalPermitNo ? `PTU NO: ${terminal.terminalPermitNo}` : '',
  ].filter(Boolean);
}
