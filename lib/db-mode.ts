import { isPrivateIp } from './rate-limit';

export type DbMode = 'cloud' | 'local';

/**
 * Whether the configured database host is a hosted/remote server or one inside
 * the store (this machine or the LAN).
 */
export function resolveDbMode(host: string | undefined): DbMode {
  const h = (host ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');

  if (!h || h === '0.0.0.0' || h === 'host.docker.internal') return 'local';
  if (isPrivateIp(h)) return 'local';
  if (h.startsWith('169.254.') || h.startsWith('fe80:')) return 'local'; // link-local
  if (!h.includes('.') && !h.includes(':')) return 'local'; // bare machine name, e.g. SERVER-PC
  if (/\.(local|lan|home\.arpa)$/.test(h)) return 'local';

  return 'cloud';
}
