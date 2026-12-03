/**
 * app-name.ts
 *
 * The name of the POS system itself ("Vendix" unless a developer renames it in
 * Developer Options → System Name). This is NOT the store's business name,
 * which lives in POS Setup and heads the receipts.
 *
 * Stored store-wide in `pos_settings.app_name` (NULL = original name) and
 * cached per machine in localStorage, so code that cannot await a fetch — print
 * templates, receipt builders — can read it synchronously. On the server there
 * is no cache and `getAppName()` returns the default.
 *
 * Install-level names (installer, shortcuts, Windows service, data folders) are
 * deliberately not driven by this: changing them would orphan the license file
 * and the database of existing installs.
 *
 * Client-safe: no server imports.
 */

export const DEFAULT_APP_NAME = 'Vendix';
/** The static `<title>` in app/layout.tsx. */
export const DEFAULT_DOCUMENT_TITLE = 'VENDIX POS';
export const APP_NAME_MAX_LENGTH = 40;
export const APP_NAME_STORAGE_KEY = 'app-name';

/** Trims and bounds a typed name; null means "use the original name". */
export function normalizeAppName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  const bounded = Array.from(cleaned).slice(0, APP_NAME_MAX_LENGTH).join('').trim();
  if (!bounded || bounded.toLowerCase() === DEFAULT_APP_NAME.toLowerCase()) return null;
  return bounded;
}

/** "Blush" → "Blush POS", but a name that already says POS is left alone. */
export function withPosSuffix(name: string): string {
  return /\bpos\b/i.test(name) ? name : `${name} POS`;
}

export function documentTitleFor(customName: string | null): string {
  return customName ? withPosSuffix(customName) : DEFAULT_DOCUMENT_TITLE;
}

// ── client store ────────────────────────────────────────────────────────────

// undefined = not read from the cache yet.
let current: string | null | undefined;
const listeners = new Set<() => void>();

function readCache(): string | null {
  try {
    if (typeof window === 'undefined') return null;
    return normalizeAppName(window.localStorage.getItem(APP_NAME_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function getCustomAppName(): string | null {
  if (current === undefined) current = readCache();
  return current;
}

export function getAppName(): string {
  return getCustomAppName() ?? DEFAULT_APP_NAME;
}

/** `getAppName()` escaped for interpolation into a print window's HTML. */
export function getAppNameHtml({ upper = false }: { upper?: boolean } = {}): string {
  const name = upper ? getAppName().toUpperCase() : getAppName();
  return name.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Applies a saved name on this machine: caches it, re-renders subscribers and
 * tells the desktop shell, which needs it for the next splash screen.
 */
export function setAppName(value: unknown): string | null {
  const name = normalizeAppName(value);
  const changed = name !== getCustomAppName();
  current = name;
  if (typeof window !== 'undefined') {
    try {
      if (name) window.localStorage.setItem(APP_NAME_STORAGE_KEY, name);
      else window.localStorage.removeItem(APP_NAME_STORAGE_KEY);
    } catch {
      // Storage blocked — the name still applies for this page view.
    }
    (window as any).electronAPI?.setAppName?.(name)?.catch?.(() => {});
  }
  if (changed) listeners.forEach(listener => listener());
  return name;
}

export function subscribeAppName(listener: () => void): () => void {
  listeners.add(listener);
  // Another window on this machine (customer display) saved a new name.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== APP_NAME_STORAGE_KEY) return;
    current = undefined;
    listener();
  };
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  };
}
