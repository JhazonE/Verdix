/**
 * app-logo.ts
 *
 * The system's own logo, replaceable in Developer Options → System Name & Logo.
 * Not the store's business logo (POS Setup).
 *
 * The picked image is redrawn in the browser as a square PNG, so only that one
 * format is ever stored (an uploaded SVG never reaches the server). Clients
 * hold just a short version string; the image itself comes from
 * /api/app-logo?v=<version> and is cached by the browser.
 *
 * Client-safe: no server imports.
 */

export const LOGO_SIZE = 256;
export const LOGO_MAX_DATA_URL_LENGTH = 600_000;
export const LOGO_VERSION_STORAGE_KEY = 'app-logo-version';
const DESKTOP_VERSION_STORAGE_KEY = 'app-logo-desktop-version';

const PNG_PREFIX = 'data:image/png;base64,';
/** The 8-byte PNG file signature, as it appears in base64. */
const PNG_SIGNATURE = 'iVBORw0KGgo';

/** The base64 body of a well-formed PNG data URL, else null. */
export function parseLogoDataUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > LOGO_MAX_DATA_URL_LENGTH) return null;
  if (!value.startsWith(PNG_PREFIX)) return null;
  const body = value.slice(PNG_PREFIX.length);
  if (!body.startsWith(PNG_SIGNATURE) || !/^[A-Za-z0-9+/]+={0,2}$/.test(body)) return null;
  return body;
}

/** Where to draw a width×height image so it sits centred in a size×size square. */
export function fitWithin(width: number, height: number, size: number) {
  const scale = size / Math.max(width, height);
  const w = Math.round(width * scale);
  const h = Math.round(height * scale);
  return { x: Math.round((size - w) / 2), y: Math.round((size - h) / 2), width: w, height: h };
}

/** null means "the original logo". */
export function normalizeLogoVersion(value: unknown): string | null {
  return typeof value === 'string' && /^[a-f0-9]{16}$/.test(value) ? value : null;
}

export function appLogoPath(version: string): string {
  return `/app-logo?v=${version}`;
}

// ── client store ────────────────────────────────────────────────────────────

// undefined = not read from the cache yet.
let current: string | null | undefined;
const listeners = new Set<() => void>();

function readCache(): string | null {
  try {
    if (typeof window === 'undefined') return null;
    return normalizeLogoVersion(window.localStorage.getItem(LOGO_VERSION_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function getAppLogoVersion(): string | null {
  if (current === undefined) current = readCache();
  return current;
}

export function setAppLogoVersion(value: unknown): string | null {
  const version = normalizeLogoVersion(value);
  const changed = version !== getAppLogoVersion();
  current = version;
  if (typeof window !== 'undefined') {
    try {
      if (version) window.localStorage.setItem(LOGO_VERSION_STORAGE_KEY, version);
      else window.localStorage.removeItem(LOGO_VERSION_STORAGE_KEY);
    } catch {
      // Storage blocked — the logo still applies for this page view.
    }
  }
  if (changed) listeners.forEach(listener => listener());
  return version;
}

export function subscribeAppLogo(listener: () => void): () => void {
  listeners.add(listener);
  // Another window on this machine (customer display) saw a new logo.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== LOGO_VERSION_STORAGE_KEY) return;
    current = undefined;
    listener();
  };
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  };
}

/**
 * Hands the logo to the desktop shell (window icon and next splash screen) when
 * it differs from what the shell was last given. A no-op in a web browser.
 */
export async function syncDesktopLogo(url: string | null, version: string | null): Promise<void> {
  const api = (window as any).electronAPI;
  if (!api?.setAppLogo) return;
  const wanted = version ?? '';
  if (window.localStorage.getItem(DESKTOP_VERSION_STORAGE_KEY) === wanted) return;

  let dataUrl: string | null = null;
  if (url) {
    const res = await fetch(url);
    if (!res.ok) return;
    const blob = await res.blob();
    dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  const result = await api.setAppLogo(dataUrl);
  if (result?.success) window.localStorage.setItem(DESKTOP_VERSION_STORAGE_KEY, wanted);
}
