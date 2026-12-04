/**
 * The software supplier's accreditation block that BIR requires at the foot of
 * what the system prints. Typed once in POS Setup > BIR and shared by every
 * slip and preview. Pure and client-safe.
 */

/** The pos_settings fields behind the block, in print order. */
export const SUPPLIER_FIELDS = [
  { key: 'supplierName', column: 'supplier_name', type: 'VARCHAR(150)', label: 'Supplier', maxLength: 150 },
  { key: 'supplierAddress', column: 'supplier_address', type: 'VARCHAR(255)', label: 'Address', maxLength: 255 },
  { key: 'supplierTin', column: 'supplier_tin', type: 'VARCHAR(50)', label: 'TIN', maxLength: 50 },
  { key: 'supplierAccreditationNo', column: 'supplier_accreditation_no', type: 'VARCHAR(100)', label: 'Accred. No.', maxLength: 100 },
  // Dates are kept as the 'YYYY-MM-DD' text the date input gives, so no time
  // zone can move them.
  { key: 'supplierAccreditationDate', column: 'supplier_accreditation_date', type: 'VARCHAR(10)', label: 'Date Issued', maxLength: 10 },
  { key: 'supplierAccreditationValidUntil', column: 'supplier_accreditation_valid_until', type: 'VARCHAR(10)', label: 'Valid Until', maxLength: 10 },
] as const;

export type SupplierFieldKey = (typeof SUPPLIER_FIELDS)[number]['key'];
export type SupplierSettings = Partial<Record<SupplierFieldKey, string | null>>;

const printedDate = (value: string) => {
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return iso ? `${iso[2]}/${iso[3]}/${iso[1]}` : value;
};

/** `[label, value]` rows; empty while nothing at all has been filled in. */
export function supplierFooterRows(settings: unknown): Array<[string, string]> {
  const source = (settings ?? {}) as Record<string, unknown>;
  const value = (key: SupplierFieldKey) => (typeof source[key] === 'string' ? (source[key] as string).trim() : '');
  if (!SUPPLIER_FIELDS.some((field) => value(field.key))) return [];
  return SUPPLIER_FIELDS
    // "Valid Until" is optional: printed only when one was entered.
    .filter((field) => field.key !== 'supplierAccreditationValidUntil' || value(field.key))
    .map((field) => {
      const text = value(field.key);
      return [field.label, text ? printedDate(text) : '______________'];
    });
}

/** The block as slip lines no wider than `columns`, wrapped between words. */
export function supplierFooterLines(settings: unknown, columns: number): string[] {
  const lines: string[] = [];
  for (const [label, value] of supplierFooterRows(settings)) {
    let current = '';
    for (const word of `${label}: ${value}`.split(/\s+/)) {
      if (!current) current = word;
      else if (current.length + 1 + word.length <= columns) current += ` ${word}`;
      else { lines.push(current); current = word; }
      while (current.length > columns) { lines.push(current.slice(0, columns)); current = current.slice(columns); }
    }
    if (current) lines.push(current);
  }
  return lines;
}

/** The supplier fields of a settings object, for payloads that copy a subset. */
export function pickSupplier(settings: unknown): SupplierSettings {
  const source = (settings ?? {}) as Record<string, unknown>;
  return Object.fromEntries(SUPPLIER_FIELDS.map((f) => [f.key, (source[f.key] as string | null | undefined) ?? null])) as SupplierSettings;
}

/** The same fields read from a raw pos_settings row (snake_case columns). */
export function supplierFromRow(row: unknown): SupplierSettings {
  const source = (row ?? {}) as Record<string, unknown>;
  return Object.fromEntries(SUPPLIER_FIELDS.map((f) => [f.key, (source[f.column] as string | null | undefined) ?? null])) as SupplierSettings;
}
