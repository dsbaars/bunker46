import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { BuildInfoDto } from '@bunker46/shared-types';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { TotpVerifiedGuard } from '../auth/guards/totp-verified.guard.js';
import { buildInfo } from '../common/build-info.js';

// Requires a login, so that the version does not tell strangers which fixes are missing.
@ApiTags('version')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, TotpVerifiedGuard)
@Controller('api/version')
export class VersionController {
  @Get()
  getVersion(): BuildInfoDto {
    return buildInfo;
  }
}
