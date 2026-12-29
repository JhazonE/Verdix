import { z } from 'zod';
import { normalizeRfid, rfidError } from '@/lib/user-rfid';

/** The RFID box of the user forms: blank, or a card number the API accepts. */
export const rfidCodeSchema = z.string().superRefine((value, ctx) => {
  const code = normalizeRfid(value);
  const message = code && rfidError(code);
  if (message) ctx.addIssue({ code: z.ZodIssueCode.custom, message });
});
