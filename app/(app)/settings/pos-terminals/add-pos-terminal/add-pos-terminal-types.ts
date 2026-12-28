import { z } from 'zod';

export const terminalSchema = z.object({
  ipAddress: z.string().optional(),
  terminalDescription: z.string().optional(),
  serialNumber: z.string().optional(),
  min: z.string().optional(),
  permitNo: z.string().optional(),
  accreditationNo: z.string().optional(),
  permitDateIssued: z.string().optional(),
  printOfficialReceipt: z.string().optional(),
  orNextReference: z.string().optional(),
  inventoryLocation: z.string().optional(),
});

export type TerminalFormValues = z.infer<typeof terminalSchema>;

export const TERMINAL_DEFAULTS: TerminalFormValues = {
  ipAddress: '',
  terminalDescription: '',
  serialNumber: '',
  min: '',
  permitNo: '',
  accreditationNo: '',
  permitDateIssued: '',
  printOfficialReceipt: 'No',
  // Last number used, not the next one: checkout increments before reading,
  // so a new terminal's first receipt is 000001.
  orNextReference: '000000',
  inventoryLocation: 'Store',
};

export const TEXT_FIELDS: { name: keyof TerminalFormValues; label: string }[] = [
  { name: 'ipAddress',           label: 'IP ADDRESS' },
  { name: 'terminalDescription', label: 'Terminal Description' },
  { name: 'serialNumber',        label: 'Serial Number' },
  { name: 'min',                 label: 'MIN' },
  { name: 'permitNo',            label: 'PERMIT NO.' },
  { name: 'accreditationNo',     label: 'ACCREDITATION NO.' },
  { name: 'orNextReference',     label: 'Last Receipt No. Used' },
];
