import {
  Injectable,
  Logger,
  UnauthorizedException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { withCode } from '../common/with-code.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { UsersService } from '../users/users.service.js';
import { TotpAttempts } from './totp-attempts.js';
import { TotpService } from './totp.service.js';
import { hashRecoveryCode } from './recovery-codes.js';
import { randomBytes, createHmac } from 'node:crypto';

interface JwtPayload {
  sub: string;
  username: string;
  totpVerified: boolean;
  totpEnabled?: boolean;
  sessionId?: string;
  role?: string;
}

interface SessionContext {
  ipAddress?: string;
  userAgent?: string;
}

/** A token presented again this soon after it was replaced is from another tab, or a repeated request. */
const CONCURRENT_REFRESH_MS = 10_000;

/** How long a replaced token can still be exchanged by a browser that did not get the new one. */
const PREVIOUS_TOKEN_MS = 24 * 60 * 60_000;

/** Also used for the lifetime of the cookie. */
export function refreshTokenDays(): number {
  return parseInt(process.env['JWT_REFRESH_EXPIRES_IN'] ?? '7d') || 7;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly totpAttempts = new TotpAttempts();

  constructor(
    private readonly prisma: PrismaService,
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly totpService: TotpService,
    @Inject('REFRESH_TOKEN_SECRET') private readonly refreshTokenSecret: string,
  ) {}

  /**
   * Keyed hash of a refresh token for storage/lookup. Refresh tokens are high-entropy random
   * values, so an HMAC (not a slow password hash) is sufficient; keying with the server's
   * refresh-token secret means a database-only leak cannot precompute or replay tokens. The
   * domain-separation prefix keeps this hash distinct from any other use of the same secret.
   */
  private hashRefreshToken(token: string): string {
    return createHmac('sha256', this.refreshTokenSecret)
      .update(`refresh-token:${token}`)
      .digest('hex');
  }

  /** The alternate for a replaced token, which only the server can make. See refreshTokens. */
  private alternateToken(previousToken: string): string {
    return createHmac('sha384', this.refreshTokenSecret)
      .update(`alternate-refresh-token:${previousToken}`)
      .digest('hex');
  }

  async register(
    username: string,
    password: string,
    sessionContext?: { ipAddress?: string; userAgent?: string },
    options?: { allowWhenUsersExist?: boolean },
  ) {
    const user = await this.usersService.create(username, password, options);
    return this.createTokens(user.id, user.username, true, sessionContext, user.role, false);
  }

  async loginWithPasskey(
    userId: string,
    sessionContext?: { ipAddress?: string; userAgent?: string },
  ) {
    // A passkey is a phishing-resistant possession+verification factor, so a successful passkey
    // login is treated as fully authenticated (totpVerified=true) and does NOT additionally require
    // a TOTP code, even when the account also has TOTP enabled. Passkey *registration* requires a
    // fully-authenticated session (TotpVerifiedGuard on /auth/passkey/register/*), so a pre-TOTP
    // partial token cannot enrol a passkey to sidestep the second factor.
    return this.createVerifiedSession(userId, sessionContext);
  }

  /** Start a session for a user who has just proven every factor that the account needs. */
  async createVerifiedSession(userId: string, sessionContext?: SessionContext) {
    const user = await this.usersService.findById(userId);
    return this.createTokens(
      user.id,
      user.username,
      true,
      sessionContext,
      user.role,
      user.totpEnabled,
    );
  }

  async login(
    username: string,
    password: string,
    sessionContext?: { ipAddress?: string; userAgent?: string },
  ) {
    const user = await this.usersService.findByUsername(username);
    const valid = await this.usersService.verifyPassword(user, password);
    if (!user || !valid)
      throw withCode(new UnauthorizedException('Invalid credentials'), 'INVALID_CREDENTIALS');

    if (user.totpEnabled) {
      return {
        requiresTotp: true,
        partialToken: await this.jwtService.signAsync(
          {
            sub: user.id,
            username: user.username,
            totpVerified: false,
            totpEnabled: true,
          },
          { expiresIn: '5m' },
        ),
      };
    }

    return this.createTokens(user.id, user.username, true, sessionContext, user.role, false);
  }

  async verifyTotp(
    userId: string,
    code: string,
    sessionContext?: { ipAddress?: string; userAgent?: string },
  ) {
    const user = await this.usersService.findById(userId);
    if (!user.totpEnabled || !user.totpSecret) {
      throw new ForbiddenException('TOTP not enabled');
    }

    // No await between the check and the count, so parallel requests cannot get extra guesses.
    if (this.totpAttempts.isBlocked(userId)) {
      throw withCode(
        new HttpException(
          {
            statusCode: HttpStatus.TOO_MANY_REQUESTS,
            message: 'Too many invalid codes. Try again in 15 minutes.',
          },
          HttpStatus.TOO_MANY_REQUESTS,
        ),
        'TOTP_TOO_MANY_ATTEMPTS',
      );
    }
    const valid = this.totpService.verifyToken(user.totpSecret, code);
    if (!valid) {
      this.totpAttempts.recordFailure(userId);
      throw withCode(new UnauthorizedException('Invalid TOTP code'), 'TOTP_CODE_INVALID');
    }
    this.totpAttempts.reset(userId);

    return this.createTokens(user.id, user.username, true, sessionContext, user.role, true);
  }

  /** The second step of a login for someone who cannot use their authenticator app. */
  async verifyRecoveryCode(userId: string, code: unknown, sessionContext?: SessionContext) {
    const user = await this.usersService.findById(userId);
    if (!user.totpEnabled) throw new ForbiddenException('TOTP not enabled');

    const valid =
      typeof code === 'string' &&
      (await this.usersService.useRecoveryCode(userId, hashRecoveryCode(userId, code)));
    if (!valid) {
      throw withCode(new UnauthorizedException('Invalid recovery code'), 'RECOVERY_CODE_INVALID');
    }
    this.logger.warn(`User ${userId} signed in with a recovery code`);
    return this.createTokens(user.id, user.username, true, sessionContext, user.role, true);
  }

  /**
   * Exchange a refresh token for a new access token, and for a new refresh token that replaces it.
   *
   * The session keeps its id, because other tabs hold access tokens that refer to it. The replaced
   * token keeps working for a while: all tabs of a browser share the cookie and may refresh at the same
   * time, and the answer with the new token can get lost on the way.
   *
   * A late request with the replaced token does not tell whether the browser has the new one. So it gets
   * an alternate token and the new one stays valid too. The first of the two that is used shows which
   * one the browser has, and ends the other. Every late request gets the same alternate token, so a
   * second one does not end the token that the browser got from the first.
   */
  async refreshTokens(
    refreshToken: string,
    sessionContext?: SessionContext,
  ): Promise<{ accessToken: string; refreshToken?: string; requiresTotp: boolean }> {
    const tokenHash = this.hashRefreshToken(refreshToken);
    const session = await this.prisma.session.findFirst({
      where: this.sessionWithToken(tokenHash),
      include: { user: true },
    });
    const now = Date.now();
    if (!session || session.expiresAt.getTime() <= now) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    const answer = async (newRefreshToken?: string) => ({
      accessToken: await this.signAccessToken(session.user, session.id, session.totpVerified),
      refreshToken: newRefreshToken,
      requiresTotp: false,
    });

    const isPrevious = session.previousTokenHash === tokenHash;
    if (isPrevious) {
      if ((session.previousExpiresAt?.getTime() ?? 0) <= now) {
        throw new UnauthorizedException('Invalid or expired refresh token');
      }
      // The other request got a new token just now, so this one does not need another.
      if (now - (session.rotatedAt?.getTime() ?? 0) < CONCURRENT_REFRESH_MS) return answer();
    }

    const newRefreshToken = isPrevious
      ? this.alternateToken(refreshToken)
      : randomBytes(48).toString('hex');
    const newTokenHash = this.hashRefreshToken(newRefreshToken);
    const { count } = await this.prisma.session.updateMany({
      where: {
        id: session.id,
        refreshTokenHash: session.refreshTokenHash,
        alternateTokenHash: session.alternateTokenHash,
      },
      data: {
        // Using the previous token does not make it last longer.
        ...(isPrevious
          ? { alternateTokenHash: newTokenHash }
          : {
              refreshTokenHash: newTokenHash,
              alternateTokenHash: null,
              previousTokenHash: tokenHash,
              previousExpiresAt: new Date(now + PREVIOUS_TOKEN_MS),
            }),
        rotatedAt: new Date(now),
        expiresAt: this.sessionExpiry(),
        ipAddress: sessionContext?.ipAddress ?? null,
        userAgent: sessionContext?.userAgent ?? null,
      },
    });
    // Another request replaced the token in the meantime, or the session was revoked. Look again.
    if (count === 0) return this.refreshTokens(refreshToken, sessionContext);
    return answer(newRefreshToken);
  }

  /** The session that a refresh token belongs to, whichever of its tokens it is. */
  private sessionWithToken(tokenHash: string) {
    return {
      OR: [
        { refreshTokenHash: tokenHash },
        { alternateTokenHash: tokenHash },
        { previousTokenHash: tokenHash },
      ],
    };
  }

  async logout(refreshToken: string) {
    const tokenHash = this.hashRefreshToken(refreshToken);
    await this.prisma.session.deleteMany({ where: this.sessionWithToken(tokenHash) });
  }

  async listSessions(userId: string, currentSessionId?: string) {
    const sessions = await this.prisma.session.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        userAgent: true,
        ipAddress: true,
        createdAt: true,
        expiresAt: true,
      },
    });
    return sessions.map((s) => ({
      id: s.id,
      userAgent: s.userAgent ?? undefined,
      ipAddress: s.ipAddress ?? undefined,
      createdAt: s.createdAt.toISOString(),
      expiresAt: s.expiresAt.toISOString(),
      current: currentSessionId ? s.id === currentSessionId : false,
    }));
  }

  async revokeSession(userId: string, sessionId: string) {
    await this.prisma.session.deleteMany({
      where: { id: sessionId, userId },
    });
  }

  async revokeAllOtherSessions(userId: string, keepSessionId?: string) {
    const where: { userId: string; id?: { not: string } } = { userId };
    if (keepSessionId) where.id = { not: keepSessionId };
    await this.prisma.session.deleteMany({ where });
  }

  private async createTokens(
    userId: string,
    username: string,
    totpVerified: boolean,
    sessionContext?: { ipAddress?: string; userAgent?: string },
    role?: string,
    totpEnabled = false,
  ) {
    const refreshToken = randomBytes(48).toString('hex');
    const session = await this.prisma.session.create({
      data: {
        userId,
        refreshTokenHash: this.hashRefreshToken(refreshToken),
        expiresAt: this.sessionExpiry(),
        totpVerified,
        ipAddress: sessionContext?.ipAddress ?? null,
        userAgent: sessionContext?.userAgent ?? null,
      },
    });

    const accessToken = await this.signAccessToken(
      { id: userId, username, role, totpEnabled },
      session.id,
      totpVerified,
    );

    return { accessToken, refreshToken, requiresTotp: false };
  }

  private sessionExpiry(): Date {
    return new Date(Date.now() + refreshTokenDays() * 24 * 60 * 60 * 1000);
  }

  private signAccessToken(
    user: { id: string; username: string; role?: string; totpEnabled: boolean },
    sessionId: string,
    totpVerified: boolean,
  ): Promise<string> {
    const payload: JwtPayload = {
      sub: user.id,
      username: user.username,
      totpVerified,
      totpEnabled: user.totpEnabled,
      sessionId,
      ...(user.role && { role: user.role }),
    };
    return this.jwtService.signAsync(payload);
  }
}
