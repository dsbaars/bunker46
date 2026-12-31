import { Injectable } from '@nestjs/common';
import { NOSTR_CONSTANTS } from '@bunker46/config';
import type { RelayStatusDto } from '@bunker46/shared-types';
import { SimplePool } from 'nostr-tools/pool';
import { finalizeEvent, getPublicKey } from 'nostr-tools/pure';
import { normalizeURL } from 'nostr-tools/utils';
import { PrismaService } from '../prisma/prisma.service.js';

export interface RelayCheck {
  url: string;
  online: boolean;
  requiresAuth: boolean;
  error: string | null;
}

/** Relays choose their own refusal text; keep what we store and show bounded. */
const MAX_ERROR_LENGTH = 300;

@Injectable()
export class RelayStatusService {
  constructor(private readonly prisma: PrismaService) {}

  async record(checks: RelayCheck[]) {
    const now = new Date();
    for (const { url: rawUrl, online, requiresAuth, error } of checks) {
      const url = normalizeURL(rawUrl);
      const data = {
        online,
        requiresAuth,
        error: error?.slice(0, MAX_ERROR_LENGTH) ?? null,
        lastCheck: now,
        ...(online ? { lastOnline: now } : {}),
      };
      await this.prisma.relayStatus.upsert({
        where: { url },
        create: { url, ...data },
        update: data,
      });
    }
  }

  /** The recorded status of each given relay, under the URL as given. */
  async list(urls: string[]): Promise<RelayStatusDto[]> {
    const rows = await this.prisma.relayStatus.findMany({
      where: { url: { in: urls.map((url) => normalizeURL(url)) } },
    });
    const byUrl = new Map(rows.map((row) => [row.url, row]));
    return urls.map((url) => {
      const row = byUrl.get(normalizeURL(url));
      return {
        url,
        online: row?.online ?? null,
        requiresAuth: row?.requiresAuth ?? false,
        error: row?.error ?? null,
        lastCheck: row?.lastCheck.toISOString() ?? null,
        lastOnline: row?.lastOnline?.toISOString() ?? null,
      };
    });
  }

  /**
   * Try to listen on a relay as a signer key, on a connection of its own. Subscribing matters: a relay
   * can accept the connection and still refuse the subscription.
   */
  async test(url: string, signerSecretKey: Uint8Array, timeoutMs = 7_000): Promise<RelayCheck> {
    const pool = new SimplePool();
    let requiresAuth = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const error = await new Promise<string | null>((resolve) => {
        timer = setTimeout(() => resolve('no answer from the relay'), timeoutMs);
        pool.subscribe(
          [url],
          { kinds: [NOSTR_CONSTANTS.NIP46_KIND], '#p': [getPublicKey(signerSecretKey)] },
          {
            // nostr-tools reports EOSE by itself after `maxWait`, so stay below that.
            maxWait: timeoutMs * 2,
            onauth: async (template) => {
              requiresAuth = true;
              return finalizeEvent(template, signerSecretKey);
            },
            // nostr-tools also calls this right before `onclose`, which must win.
            oneose: () => queueMicrotask(() => resolve(null)),
            onclose: ([closed]) => resolve(closed?.reason || 'closed by the relay'),
          },
        );
      });
      return {
        url,
        online: error === null,
        requiresAuth,
        error: error?.slice(0, MAX_ERROR_LENGTH) ?? null,
      };
    } finally {
      clearTimeout(timer);
      pool.destroy();
    }
  }
}
