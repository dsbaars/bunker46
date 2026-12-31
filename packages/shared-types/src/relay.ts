import { z } from 'zod';
import type { ApiErrorCode } from './api.js';

const errorCode = (code: ApiErrorCode) => ({ code });

function isPrivateIpv4(a: number, b: number, c: number): boolean {
  if (a === 0) return true; // 0.0.0.0/8 ("this host")
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / metadata)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (carrier-grade NAT, Tailscale)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 (protocol assignments)
  return false;
}

/** The eight 16-bit groups of an IPv6 address in the form `URL` gives it: hex only, `::` once. */
function ipv6Groups(address: string): number[] {
  const [head = '', tail] = address.split('::');
  const parse = (part: string) =>
    part === '' ? [] : part.split(':').map((group) => Number.parseInt(group, 16));
  const start = parse(head);
  if (tail === undefined) return start;
  const end = parse(tail);
  return [...start, ...new Array<number>(8 - start.length - end.length).fill(0), ...end];
}

function isPrivateIpv6(address: string): boolean {
  const groups = ipv6Groups(address);
  const [first = 0, second = 0] = groups;
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 (unique local)
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 (link-local)

  // Addresses that carry an IPv4 address reach that address.
  const embedded = (high = 0, low = 0) => isPrivateIpv4(high >> 8, high & 0xff, low >> 8);
  if (first === 0x2002) return embedded(second, groups[2]); // 2002::/16 (6to4)
  if (first === 0x64 && second === 0xff9b) {
    if (groups[2] === 1) return true; // 64:ff9b:1::/48 (NAT64 for local use)
    return embedded(groups[6], groups[7]); // 64:ff9b::/96 (NAT64)
  }
  // ::/96 (IPv4-compatible, also :: and ::1), ::ffff:0:0/96 (IPv4-mapped) and
  // ::ffff:0:0:0/96 (IPv4-translated)
  const prefix = groups.slice(0, 6).join(':');
  if (['0:0:0:0:0:0', '0:0:0:0:0:65535', '0:0:0:0:65535:0'].includes(prefix))
    return embedded(groups[6], groups[7]);
  return false;
}

/**
 * Returns true if the hostname is a private IP, localhost, or metadata endpoint
 * (SSRF prevention for relay URLs). Expects `URL.hostname`, which has already brought other
 * spellings (`0x7f.1`, `[::ffff:127.0.0.1]`) into one form.
 */
function isPrivateOrLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.startsWith('[')) return isPrivateIpv6(host.slice(1, -1));
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(host);
  return ipv4 !== null && isPrivateIpv4(Number(ipv4[1]), Number(ipv4[2]), Number(ipv4[3]));
}

/** The same check for an IP address as DNS returns it. Anything that is not an address is private. */
export function isPrivateAddress(address: string): boolean {
  try {
    return isPrivateOrLocalHost(
      new URL(address.includes(':') ? `ws://[${address}]` : `ws://${address}`).hostname,
    );
  } catch {
    return true;
  }
}

/**
 * Valid relay URL: must be wss:// and must not point to private/local/metadata hosts. This can't tell
 * where a host name leads; the server checks that when it connects.
 */
export const SafeRelayUrlSchema = z
  .string()
  .url()
  .refine((url) => url.startsWith('wss://'), {
    message: 'Only wss:// relay URLs are allowed',
    params: errorCode('RELAY_URL_NOT_WSS'),
  })
  .refine(
    (url) => {
      try {
        const u = new URL(url);
        return !isPrivateOrLocalHost(u.hostname);
      } catch {
        return false;
      }
    },
    {
      message: 'Relay URL must not point to private, localhost, or metadata addresses',
      params: errorCode('RELAY_URL_PRIVATE'),
    },
  );

/** Array of safe relay URLs for use in API request bodies. */
export const SafeRelayUrlsSchema = z.array(SafeRelayUrlSchema);

/** Why a relay URL was refused. */
export function relayUrlErrorCode(error: z.ZodError): ApiErrorCode {
  const issue = error.issues[0];
  const code = issue?.code === 'custom' ? (issue.params?.['code'] as ApiErrorCode) : undefined;
  return code ?? 'RELAY_URL_INVALID';
}

export type SafeRelayUrl = z.infer<typeof SafeRelayUrlSchema>;
export type SafeRelayUrls = z.infer<typeof SafeRelayUrlsSchema>;

/** What the bunker last found when it tried to listen on a relay. */
export interface RelayStatusDto {
  url: string;
  /** Whether it could listen there; null while the relay has not been checked yet. */
  online: boolean | null;
  /** The relay requires a NIP-42 login. */
  requiresAuth: boolean;
  error: string | null;
  lastCheck: string | null;
  /** Last time the bunker could listen there. */
  lastOnline: string | null;
}
