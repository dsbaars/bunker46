import {
  BadRequestException,
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Patch,
  Body,
  Param,
  UseGuards,
  Req,
  HttpCode,
  HttpStatus,
  Inject,
  forwardRef,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import { withCode } from '../common/with-code.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { TotpVerifiedGuard } from '../auth/guards/totp-verified.guard.js';
import { ConnectionsService } from './connections.service.js';
import { BunkerService } from '../bunker/bunker.service.js';
import {
  parsePermissionList,
  PermissionDescriptorsSchema,
  SafeRelayUrlsSchema,
  relayUrlErrorCode,
  type PermissionDescriptor,
} from '@bunker46/shared-types';
import type { FastifyRequest } from 'fastify';

type AuthReq = FastifyRequest & { user: { sub: string } };

/** Trim an untrusted key label. Throws a 400 unless 1 to 100 characters remain. */
function parseKeyLabel(label: unknown): string {
  const trimmed = typeof label === 'string' ? label.trim() : '';
  if (!trimmed || trimmed.length > 100) {
    throw withCode(
      new BadRequestException('Label must be between 1 and 100 characters'),
      'KEY_LABEL_LENGTH',
    );
  }
  return trimmed;
}

@ApiTags('connections')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, TotpVerifiedGuard)
@Controller('api/connections')
export class ConnectionsController {
  constructor(
    private readonly connectionsService: ConnectionsService,
    @Inject(forwardRef(() => BunkerService))
    private readonly bunkerService: BunkerService,
  ) {}

  @Get()
  async list(@Req() req: AuthReq) {
    return this.connectionsService.listConnections(req.user.sub);
  }

  @Get('nsec-keys')
  async listNsecKeys(@Req() req: AuthReq) {
    return this.connectionsService.getNsecKeys(req.user.sub);
  }

  @Post('nsec-keys')
  async addNsecKey(
    @Req() req: AuthReq,
    // Untrusted: the service validates the key pair. The body is undefined when none was sent.
    @Body() body?: { nsecHex?: unknown; publicKey?: unknown; label?: unknown },
  ) {
    return this.connectionsService.addNsecKey(
      req.user.sub,
      body?.nsecHex,
      body?.publicKey,
      parseKeyLabel(body?.label ?? 'Default Key'),
    );
  }

  @Patch('nsec-keys/:keyId')
  async updateNsecKeyLabel(
    @Req() req: AuthReq,
    @Param('keyId') keyId: string,
    @Body() body?: { label?: unknown },
  ) {
    return this.connectionsService.updateNsecKeyLabel(
      keyId,
      req.user.sub,
      parseKeyLabel(body?.label),
    );
  }

  @Delete('nsec-keys/:keyId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteNsecKey(@Req() req: AuthReq, @Param('keyId') keyId: string) {
    const publicKey = await this.connectionsService.deleteNsecKey(keyId, req.user.sub);
    await this.bunkerService.syncKeys([publicKey]);
  }

  @Get(':id')
  async get(@Req() req: AuthReq, @Param('id') id: string) {
    return this.connectionsService.getConnection(id, req.user.sub);
  }

  @Post()
  async create(
    @Req() req: AuthReq,
    @Body()
    body: {
      nsecKeyId: string;
      clientPubkey: string;
      name?: string;
      logoUrl?: string;
      relays?: string[];
      secret?: string;
      remotePubkey?: string;
      /** Permissions the operator confirmed. These are granted. */
      permissions?: unknown;
      /** Permissions the app asks for. Without `permissions` they await the operator's approval. */
      perms?: string;
      type?: 'nostrconnect' | 'bunker';
    },
  ) {
    let permissions: PermissionDescriptor[] | undefined;
    if (body.permissions !== undefined) {
      const parsed = PermissionDescriptorsSchema.safeParse(body.permissions);
      if (!parsed.success)
        throw withCode(new BadRequestException('Invalid permissions'), 'PERMISSIONS_INVALID');
      permissions = parsed.data;
    }
    let validatedRelays: string[] | undefined;
    if (body.relays != null && body.relays.length > 0) {
      const parsed = SafeRelayUrlsSchema.safeParse(body.relays);
      if (!parsed.success) {
        throw withCode(
          new BadRequestException(
            parsed.error.flatten().formErrors.join(' ') || 'Invalid relay URLs',
          ),
          relayUrlErrorCode(parsed.error),
        );
      }
      validatedRelays = parsed.data;
    }
    const conn = await this.connectionsService.createConnection(
      req.user.sub,
      body.nsecKeyId,
      body.clientPubkey,
      { ...body, relays: validatedRelays ?? body.relays },
      permissions,
    );

    // `perms` comes from the app's nostrconnect:// URI, so like the perms of a connect request it is a
    // request, not a grant.
    if (!permissions && typeof body.perms === 'string') {
      await this.connectionsService.requestPermissions(conn.id, parsePermissionList(body.perms));
    }

    await this.bunkerService.syncUser(req.user.sub);

    if (body.type === 'nostrconnect' && body.secret) {
      await this.bunkerService.sendConnectResponse(
        body.nsecKeyId,
        req.user.sub,
        body.clientPubkey,
        body.secret,
        validatedRelays ?? body.relays ?? [],
      );
      await this.connectionsService.updateConnectionStatus(conn.id, 'ACTIVE');
    }

    return this.connectionsService.getConnection(conn.id, req.user.sub);
  }

  @Put(':id/permissions')
  async setPermissions(
    @Req() req: AuthReq,
    @Param('id') id: string,
    @Body() body: { permissions: PermissionDescriptor[] },
  ) {
    await this.connectionsService.getConnection(id, req.user.sub);
    await this.connectionsService.setPermissions(id, body.permissions);
    return { success: true };
  }

  /** Replace the relays this connection uses on top of the user's own. */
  @Put(':id/relays')
  async setRelays(
    @Req() req: AuthReq,
    @Param('id') id: string,
    @Body() body: { relays: string[] },
  ) {
    const parsed = SafeRelayUrlsSchema.safeParse(body?.relays);
    if (!parsed.success) {
      throw withCode(
        new BadRequestException(parsed.error.issues[0]?.message ?? 'Invalid relay URLs'),
        relayUrlErrorCode(parsed.error),
      );
    }
    const relays = [...new Set(parsed.data)];
    await this.connectionsService.setRelays(id, req.user.sub, relays);
    await this.bunkerService.syncUser(req.user.sub);
    return { relays };
  }

  // Approve the listed client-requested (pending) permissions. There is no "approve all": the client
  // may have added requests since the operator loaded the list.
  @Post(':id/permissions/approve')
  @HttpCode(HttpStatus.OK)
  async approvePermissionRequests(
    @Req() req: AuthReq,
    @Param('id') id: string,
    @Body() body: { permissions?: unknown },
  ) {
    const parsed = PermissionDescriptorsSchema.min(1).safeParse(body?.permissions);
    if (!parsed.success) {
      throw new BadRequestException('permissions must list the requests to approve');
    }
    await this.connectionsService.approveRequests(id, req.user.sub, parsed.data);
    return { success: true };
  }

  // Deny (delete) client-requested (pending) permissions; omit `permissions` to deny all pending.
  @Post(':id/permissions/deny')
  @HttpCode(HttpStatus.OK)
  async denyPermissionRequests(
    @Req() req: AuthReq,
    @Param('id') id: string,
    @Body() body: { permissions?: PermissionDescriptor[] },
  ) {
    await this.connectionsService.denyRequests(id, req.user.sub, body?.permissions);
    return { success: true };
  }

  @Patch(':id/status')
  async updateStatus(
    @Req() req: AuthReq,
    @Param('id') id: string,
    @Body() body: { status: 'ACTIVE' | 'REVOKED' },
  ) {
    await this.connectionsService.getConnection(id, req.user.sub);
    const conn = await this.connectionsService.updateConnectionStatus(id, body.status);
    await this.bunkerService.syncUser(req.user.sub);
    return conn;
  }

  @Patch(':id/logging')
  async toggleLogging(
    @Req() req: AuthReq,
    @Param('id') id: string,
    @Body() body: { enabled: boolean },
  ) {
    return this.connectionsService.toggleLogging(id, req.user.sub, body.enabled);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Req() req: AuthReq, @Param('id') id: string) {
    await this.connectionsService.deleteConnection(id, req.user.sub);
    await this.bunkerService.syncUser(req.user.sub);
  }
}
