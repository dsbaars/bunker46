import {
  BadRequestException,
  NotFoundException,
  Controller,
  Post,
  Get,
  Patch,
  Body,
  UseGuards,
  Req,
  Inject,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  SafeRelayUrlSchema,
  SafeRelayUrlsSchema,
  PermissionDescriptorsSchema,
  relayUrlErrorCode,
  type ApiErrorCode,
  type PermissionDescriptor,
  type RelayStatusDto,
} from '@bunker46/shared-types';
import { RELAY_TEST_LIMIT } from '../common/rate-limits.js';
import { withCode } from '../common/with-code.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { TotpVerifiedGuard } from '../auth/guards/totp-verified.guard.js';
import { BunkerService } from './bunker.service.js';
import { RelayStatusService } from './relay-status.service.js';
import { BunkerUriService } from './bunker-uri.service.js';
import { ConnectionsService } from '../connections/connections.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { NOSTR_DEFAULT_RELAYS_INJECTION_TOKEN } from '@bunker46/config';
import type { FastifyRequest } from 'fastify';
import { hexToBytes } from '@noble/hashes/utils.js';
import { generateSecretKey } from 'nostr-tools/pure';
import { randomBytes } from 'node:crypto';

type AuthReq = FastifyRequest & { user: { sub: string } };

@ApiTags('bunker')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, TotpVerifiedGuard)
@Controller('api/bunker')
export class BunkerController {
  constructor(
    private readonly bunkerService: BunkerService,
    private readonly relayStatus: RelayStatusService,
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

    return {
      type: 'invalid',
      error: 'Unrecognized URI format',
      code: 'URI_INVALID' satisfies ApiErrorCode,
    };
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

    // Operator-chosen permission seed. An empty list means that the connection may do nothing; only an
    // absent list falls back to the conservative defaults.
    let permissions: PermissionDescriptor[] | undefined;
    if (body.permissions !== undefined) {
      const parsed = PermissionDescriptorsSchema.safeParse(body.permissions);
      if (!parsed.success)
        throw withCode(new BadRequestException('Invalid permissions'), 'PERMISSIONS_INVALID');
      permissions = parsed.data;
    }

    const relays = await this.getActiveRelaysForUser(req.user.sub);
    const secret = randomBytes(16).toString('hex');

    this.bunkerService.registerPendingSecret(key.publicKey, secret, {
      userId: req.user.sub,
      nsecKeyId: body.nsecKeyId,
      name: body.name || 'Bunker46',
      permissions,
    });

    await this.bunkerService.syncUser(req.user.sub);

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
    await this.bunkerService.syncUser(req.user.sub);
    return { shareRelayConnections: body.enabled };
  }

  @Post('relays')
  async setRelays(@Req() req: AuthReq, @Body() body: { relays: string[] }) {
    const parsed = SafeRelayUrlsSchema.safeParse(body.relays ?? []);
    if (!parsed.success) {
      throw withCode(
        new BadRequestException(
          parsed.error.flatten().formErrors.join(' ') || 'Invalid relay URLs',
        ),
        relayUrlErrorCode(parsed.error),
      );
    }
    const relays = [...new Set(parsed.data)];
    await this.prisma.relayConfig.deleteMany({ where: { userId: req.user.sub } });
    if (relays.length > 0) {
      await this.prisma.relayConfig.createMany({
        data: relays.map((url) => ({ url, userId: req.user.sub })),
      });
    }
    await this.bunkerService.syncUser(req.user.sub);
    return { relays };
  }

  /** Status of every relay the user's keys listen on: their own (or default) ones and those of connections. */
  @Get('relays/status')
  async getRelayStatuses(@Req() req: AuthReq): Promise<RelayStatusDto[]> {
    const connections = await this.prisma.bunkerConnection.findMany({
      where: { userId: req.user.sub },
      select: { relays: true },
    });
    const urls = [
      ...(await this.getActiveRelaysForUser(req.user.sub)),
      ...connections.flatMap((c) => c.relays),
    ];
    return this.relayStatus.list([...new Set(urls)]);
  }

  /** Try a relay from the server, before or after adding it. */
  @Post('relays/test')
  @HttpCode(HttpStatus.OK)
  @Throttle(RELAY_TEST_LIMIT)
  async testRelay(@Req() req: AuthReq, @Body() body: { url: string; nsecKeyId?: string }) {
    const url = SafeRelayUrlSchema.safeParse(body?.url);
    if (!url.success) {
      throw withCode(
        new BadRequestException(url.error.issues[0]?.message ?? 'Invalid relay URL'),
        relayUrlErrorCode(url.error),
      );
    }
    // Relays that require a login may only admit certain keys, so test as one the user really uses.
    const { nsecKeyId } = body;
    const validId = nsecKeyId === undefined || typeof nsecKeyId === 'string';
    const key = validId
      ? await this.prisma.nsecKey.findFirst({
          where: { userId: req.user.sub, id: nsecKeyId },
          orderBy: { createdAt: 'asc' },
        })
      : null;
    if (!key && nsecKeyId !== undefined)
      throw withCode(new NotFoundException('Key not found'), 'KEY_NOT_FOUND');
    const secretKey = key
      ? hexToBytes(await this.connectionsService.getDecryptedNsec(key.id, req.user.sub))
      : generateSecretKey();
    return this.relayStatus.test(url.data, secretKey);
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
