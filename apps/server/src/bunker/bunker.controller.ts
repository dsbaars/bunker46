import {
  BadRequestException,
  Controller,
  Post,
  Get,
  Patch,
  Body,
  UseGuards,
  Req,
  Inject,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import { SafeRelayUrlsSchema, PermissionDescriptorSchema } from '@bunker46/shared-types';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { TotpVerifiedGuard } from '../auth/guards/totp-verified.guard.js';
import { BunkerService } from './bunker.service.js';
import { BunkerUriService } from './bunker-uri.service.js';
import { ConnectionsService } from '../connections/connections.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { NOSTR_DEFAULT_RELAYS_INJECTION_TOKEN } from '@bunker46/config';
import type { FastifyRequest } from 'fastify';
import { randomBytes } from 'node:crypto';

type AuthReq = FastifyRequest & { user: { sub: string } };

@ApiTags('bunker')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, TotpVerifiedGuard)
@Controller('api/bunker')
export class BunkerController {
  constructor(
    private readonly bunkerService: BunkerService,
    private readonly uriService: BunkerUriService,
    private readonly connectionsService: ConnectionsService,
    private readonly prisma: PrismaService,
    @Inject(NOSTR_DEFAULT_RELAYS_INJECTION_TOKEN)
    private readonly defaultRelays: string[],
  ) {}

  @Post('parse-uri')
  async parseUri(@Body() body: { uri: string }) {
    const bunker = this.uriService.parseBunkerUri(body.uri);
    if (bunker) return { type: 'bunker', ...bunker };

    const nostrConnect = this.uriService.parseNostrConnectUri(body.uri);
    if (nostrConnect) return { type: 'nostrconnect', ...nostrConnect };

    return { type: 'invalid', error: 'Unrecognized URI format' };
  }

  @Post('generate-bunker-uri')
  async generateBunkerUri(
    @Req() req: AuthReq,
    @Body() body: { nsecKeyId: string; name?: string; permissions?: unknown },
  ) {
    const key = await this.prisma.nsecKey.findUnique({ where: { id: body.nsecKeyId } });
    if (!key || key.userId !== req.user.sub) {
      throw new Error('Key not found');
    }

    // Operator-chosen permission seed (default-deny, operator-authoritative). Validated and deduped;
    // an absent/empty/invalid list leaves the connection to fall back to the conservative defaults.
    const parsedPerms = PermissionDescriptorSchema.array().safeParse(body.permissions);
    const permissions = parsedPerms.success ? parsedPerms.data : undefined;

    const relays = await this.getActiveRelaysForUser(req.user.sub);
    const secret = randomBytes(16).toString('hex');

    this.bunkerService.registerPendingSecret(key.publicKey, secret, {
      userId: req.user.sub,
      nsecKeyId: body.nsecKeyId,
      name: body.name || 'Bunker46',
      permissions,
    });

    await this.bunkerService.ensureListeningForConnection(body.nsecKeyId, req.user.sub, relays);

    const uri = this.uriService.buildBunkerUri(key.publicKey, relays, secret);
    return { uri, secret, signerPubkey: key.publicKey, relays };
  }

  @Get('relays')
  async getRelays(@Req() req: AuthReq) {
    const relays = await this.prisma.relayConfig.findMany({
      where: { userId: req.user.sub },
      orderBy: { createdAt: 'asc' },
    });
    const { shareRelayConnections } = await this.prisma.user.findUniqueOrThrow({
      where: { id: req.user.sub },
      select: { shareRelayConnections: true },
    });
    return { relays, defaults: [...this.defaultRelays], shareRelayConnections };
  }

  @Patch('relays/sharing')
  async setRelaySharing(@Req() req: AuthReq, @Body() body: { enabled: boolean }) {
    if (typeof body?.enabled !== 'boolean') {
      throw new BadRequestException('enabled must be a boolean');
    }
    await this.prisma.user.update({
      where: { id: req.user.sub },
      data: { shareRelayConnections: body.enabled },
    });
    await this.bunkerService.setConnectionSharing(req.user.sub, body.enabled);
    return { shareRelayConnections: body.enabled };
  }

  @Post('relays')
  async setRelays(@Req() req: AuthReq, @Body() body: { relays: string[] }) {
    const parsed = SafeRelayUrlsSchema.safeParse(body.relays ?? []);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.flatten().formErrors.join(' ') || 'Invalid relay URLs',
      );
    }
    const relays = [...new Set(parsed.data)];
    await this.prisma.relayConfig.deleteMany({ where: { userId: req.user.sub } });
    if (relays.length > 0) {
      await this.prisma.relayConfig.createMany({
        data: relays.map((url) => ({ url, userId: req.user.sub })),
      });
    }
    return { relays };
  }

  @Get('status')
  async getStatus() {
    return {
      activeListeners: this.bunkerService.getActiveListenerCount(),
      pendingSecrets: this.bunkerService.getPendingSecretCount(),
    };
  }

  private async getActiveRelaysForUser(userId: string): Promise<string[]> {
    const configured = await this.prisma.relayConfig.findMany({
      where: { userId },
      select: { url: true },
      orderBy: { createdAt: 'asc' },
    });
    if (configured.length > 0) return configured.map((r) => r.url);
    return [...this.defaultRelays];
  }
}
