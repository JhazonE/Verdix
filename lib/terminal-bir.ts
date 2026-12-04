import { query } from './mysql';
import type { TerminalBirFields } from './slip-header';

/**
 * The issuing terminal's BIR numbers, for a slip to print. Never throws: the
 * return it belongs to is already committed.
 */
export async function terminalBirFields(terminalId?: string | null): Promise<TerminalBirFields> {
  if (!terminalId) return {};
  try {
    const [row] = (await query(
      'SELECT min_number, serial_number, accreditation_no, permit_no FROM pos_terminals WHERE id = ?',
      [terminalId]
    )) as any[];
    if (!row) return {};
    return {
      terminalMin: row.min_number,
      terminalSerialNumber: row.serial_number,
      terminalAccreditationNo: row.accreditation_no,
      terminalPermitNo: row.permit_no,
    };
  } catch (error) {
    console.error('Could not read the terminal BIR numbers:', error);
    return {};
  }
}
