// Which back-office user the browser is signed in as, sent along with every
// same-origin request so server-written audit entries can name them. Client-safe.

export const AUDIT_ACTOR_COOKIE = 'audit_actor';

export function rememberAuditActor(uid: string | null | undefined): void {
  if (typeof document === 'undefined') return;
  const value = uid ? encodeURIComponent(uid) : '';
  const expiry = uid ? '' : '; Max-Age=0';
  document.cookie = `${AUDIT_ACTOR_COOKIE}=${value}; Path=/; SameSite=Lax${expiry}`;
}

/** The user a request acts for: the id it names, else the back-office session cookie. */
export function actorFrom(request: Request | null, userId?: unknown): string | null {
  if (typeof userId === 'string' && userId.trim()) return userId.trim();
  const cookie = request?.headers.get('cookie') ?? '';
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${AUDIT_ACTOR_COOKIE}=([^;]+)`));
  return match ? decodeURIComponent(match[1]) : null;
}
