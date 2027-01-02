import {
  BadRequestException,
  Controller,
  Get,
  Patch,
  Body,
  UseGuards,
  Req,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { TotpVerifiedGuard } from '../auth/guards/totp-verified.guard.js';
import { UsersService } from './users.service.js';
import { CREDENTIALS_LIMIT } from '../common/rate-limits.js';
import { withCode } from '../common/with-code.js';
import {
  UpdateUserSettingsSchema,
  type UserProfileDto,
  type UserSettingsDto,
} from '@bunker46/shared-types';
import type { FastifyRequest } from 'fastify';

@ApiTags('users')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, TotpVerifiedGuard)
@Controller('api/users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('me')
  async getProfile(
    @Req() req: FastifyRequest & { user: { sub: string } },
  ): Promise<UserProfileDto> {
    const user = await this.usersService.findById(req.user.sub);
    const passkeysCount = await this.usersService.getPasskeyCount(user.id);
    const recoveryCodesLeft = await this.usersService.getRecoveryCodeCount(user.id);
    return {
      id: user.id,
      username: user.username,
      totpEnabled: user.totpEnabled,
      recoveryCodesLeft,
      passkeysCount,
      createdAt: user.createdAt.toISOString(),
    };
  }

  @Patch('me/password')
  @Throttle(CREDENTIALS_LIMIT)
  @HttpCode(HttpStatus.OK)
  async changePassword(
    @Req() req: FastifyRequest & { user: { sub: string; sessionId?: string } },
    @Body() body: { currentPassword: string; newPassword: string },
  ) {
    // Pass the current session id so it is kept while all other sessions are revoked (H1).
    await this.usersService.updatePassword(
      req.user.sub,
      body.currentPassword,
      body.newPassword,
      req.user.sessionId,
    );
    return { success: true };
  }

  @Get('me/settings')
  async getSettings(
    @Req() req: FastifyRequest & { user: { sub: string } },
  ): Promise<UserSettingsDto> {
    return this.usersService.getUserSettings(req.user.sub);
  }

  @Patch('me/settings')
  @HttpCode(HttpStatus.OK)
  async updateSettings(
    @Req() req: FastifyRequest & { user: { sub: string } },
    @Body() body: unknown,
  ): Promise<UserSettingsDto> {
    const parsed = UpdateUserSettingsSchema.safeParse(body);
    if (!parsed.success) {
      throw withCode(new BadRequestException('Invalid settings'), 'SETTINGS_INVALID');
    }
    return this.usersService.updateUserSettings(req.user.sub, parsed.data);
  }
}
