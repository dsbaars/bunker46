import { parsePermissionList, type PermissionDescriptor } from '@bunker46/shared-types';
import { i18n } from '@/i18n';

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

type Permission = { method: string; kind?: number | null };

/** Identifies a permission, in any language. */
export function permissionId(perm: Permission): string {
  return perm.kind != null ? `${perm.method}:${perm.kind}` : perm.method;
}

export function permissionLabel(perm: Permission): string {
  if (perm.kind == null && perm.method === 'sign_event') {
    return i18n.global.t('permissions.signEventAllKinds');
  }
  return permissionId(perm);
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
  return [...new Map(gated.map((p) => [permissionId(p), p])).values()];
}
