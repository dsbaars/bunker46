import { parsePermissionList, type PermissionDescriptor } from '@bunker46/shared-types';

/**
 * Methods the signer only allows with a permission; connect, ping, get_public_key, switch_relays and
 * logout are always available.
 */
export const GATED_METHODS = [
  'sign_event',
  'nip04_encrypt',
  'nip04_decrypt',
  'nip44_encrypt',
  'nip44_decrypt',
] as const satisfies PermissionDescriptor['method'][];

export function permissionLabel(perm: { method: string; kind?: number | null }): string {
  if (perm.kind != null) return `${perm.method}:${perm.kind}`;
  return perm.method === 'sign_event' ? 'sign_event (all kinds)' : perm.method;
}

/**
 * The gated permissions that a nostrconnect:// URI asks for, without duplicates, or null when it does
 * not ask for any permission.
 */
export function requestedPermissions(uri: string): PermissionDescriptor[] | null {
  if (!uri.startsWith('nostrconnect://')) return null;
  const query = uri.split('#', 1)[0]!.split('?').slice(1).join('?');
  const requested = parsePermissionList(new URLSearchParams(query).get('perms') ?? '');
  if (requested.length === 0) return null;
  const gated = requested.filter((p) => GATED_METHODS.some((method) => method === p.method));
  return [...new Map(gated.map((p) => [permissionLabel(p), p])).values()];
}
