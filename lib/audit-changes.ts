// Old and new values for the audit trail. Pure: no database.

export type AuditChanges = Record<string, { old: unknown; new: unknown }>;

const SECRET_KEY = /password|secret|token|api_?key/i;
const HIDDEN = '(hidden)';

// MySQL hands back 1/0, '5.00' and parsed JSON where a form sends true/false,
// 5 and a string; none of those is a change.
function comparable(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') return JSON.stringify(value);
  const text = String(value);
  if (/^-?\d+(\.\d+)?$/.test(text)) return String(Number(text));
  if (/^\s*[[{]/.test(text)) {
    try {
      return JSON.stringify(JSON.parse(text));
    } catch {
      return text;
    }
  }
  return text;
}

/** What `after` changes in `before`, or null. Only keys `after` actually sends count. */
export function diffChanges(before: Record<string, unknown>, after: Record<string, unknown>): AuditChanges | null {
  const changes: AuditChanges = {};
  for (const [key, value] of Object.entries(after)) {
    if (value === undefined || comparable(before[key]) === comparable(value)) continue;
    changes[key] = SECRET_KEY.test(key)
      ? { old: HIDDEN, new: HIDDEN }
      : { old: before[key] ?? null, new: value };
  }
  return Object.keys(changes).length ? changes : null;
}
