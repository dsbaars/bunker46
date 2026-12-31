import { z } from 'zod';
import { Nip46Method } from './nip46.js';

/** Whether a value is an event kind that NIP-01 allows. */
export function isEventKind(kind: unknown): kind is number {
  return Number.isInteger(kind) && (kind as number) >= 0 && (kind as number) <= 65535;
}

export const PermissionDescriptorSchema = z.object({
  method: Nip46Method,
  kind: z.number().int().nonnegative().optional(),
});
export type PermissionDescriptor = z.infer<typeof PermissionDescriptorSchema>;

/** An operator's explicit choice of permissions. An empty list is a valid choice: it grants nothing. */
export const PermissionDescriptorsSchema = z.array(PermissionDescriptorSchema);

/**
 * Conservative default permissions seeded on a newly created connection when the operator does not
 * supply an explicit set.
 *
 * Bounded to common signing kinds (profile, note, contacts, DM, reaction). It deliberately grants
 * NO nip04/nip44 decrypt (nor encrypt), so a fresh connection can never act as a blanket decryption
 * oracle on the user's key. The RPC handler is default-deny, so a connection with zero permissions
 * can perform no signing/encryption until these — or explicit permissions — are granted.
 */
export const DEFAULT_CONNECTION_PERMISSIONS: readonly PermissionDescriptor[] = [
  { method: 'sign_event', kind: 0 }, // profile metadata
  { method: 'sign_event', kind: 1 }, // short text note
  { method: 'sign_event', kind: 3 }, // contacts / follow list
  { method: 'sign_event', kind: 4 }, // encrypted direct message
  { method: 'sign_event', kind: 7 }, // reaction
];

export function parsePermissionString(perm: string): PermissionDescriptor {
  const [method, kindStr] = perm.split(':');
  const parsed = Nip46Method.parse(method);
  if (kindStr === undefined) return { method: parsed, kind: undefined };
  // No kind means every kind, so a malformed one must never be read as "no kind".
  if (!/^\d+$/.test(kindStr) || !isEventKind(Number(kindStr))) {
    throw new Error(`Invalid event kind: ${kindStr}`);
  }
  return { method: parsed, kind: Number(kindStr) };
}

export function formatPermission(perm: PermissionDescriptor): string {
  return perm.kind !== undefined ? `${perm.method}:${perm.kind}` : perm.method;
}

export function parsePermissionList(perms: string): PermissionDescriptor[] {
  const results: PermissionDescriptor[] = [];
  for (const s of perms.split(',')) {
    const trimmed = s.trim();
    if (!trimmed) continue;
    try {
      results.push(parsePermissionString(trimmed));
    } catch {
      // skip unknown methods and malformed kinds
    }
  }
  return results;
}

export function checkPermission(
  granted: PermissionDescriptor[],
  required: PermissionDescriptor,
): boolean {
  return granted.some(
    (g) => g.method === required.method && (g.kind === undefined || g.kind === required.kind),
  );
}
