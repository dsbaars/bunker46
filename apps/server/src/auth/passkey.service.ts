import {
  Injectable,
  Logger,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import type { RegistrationResponseJSON, AuthenticationResponseJSON } from '@simplewebauthn/server';
import { withCode } from '../common/with-code.js';
import { PrismaService } from '../prisma/prisma.service.js';

interface StoredChallenge {
  challenge: string;
  expiresAt: number;
}

/** How long a generated WebAuthn challenge stays valid before it must be reissued. */
const CHALLENGE_TTL_MS = 5 * 60 * 1000;

/** Extract the challenge from a WebAuthn clientDataJSON (base64url), or null if unparseable. */
function parseClientChallenge(clientDataJSON: string): string | null {
  try {
    const json = Buffer.from(clientDataJSON, 'base64url').toString('utf8');
    const clientData = JSON.parse(json) as { challenge?: unknown };
    return typeof clientData.challenge === 'string' ? clientData.challenge : null;
  } catch {
    return null;
  }
}

@Injectable()
export class PasskeyService {
  private readonly logger = new Logger(PasskeyService.name);
  private readonly rpName: string;
  private readonly rpId: string;
  private readonly origin: string;

  /**
   * Server-issued challenges, keyed by user id (registration) or by the challenge value itself (login,
   * where no user is known when options are generated). The expected challenge is always taken from
   * here — never from client-supplied data — which keeps freshness and replay protection intact.
   * In-memory, so challenges are not shared across multiple server instances.
   */
  private readonly challenges = new Map<string, StoredChallenge>();

  constructor(private readonly prisma: PrismaService) {
    this.rpName = process.env['WEBAUTHN_RP_NAME'] ?? 'Bunker46';
    this.rpId = process.env['WEBAUTHN_RP_ID'] ?? 'localhost';
    this.origin = process.env['WEBAUTHN_ORIGIN'] ?? 'http://localhost:5173';
  }

  private storeChallenge(key: string, challenge: string): void {
    this.pruneExpiredChallenges();
    this.challenges.set(key, { challenge, expiresAt: Date.now() + CHALLENGE_TTL_MS });
  }

  /**
   * Atomically take a stored, unexpired challenge (returns it and removes it), or null. Consuming on
   * read — before the async verification — gives strict one-time-use semantics: a challenge cannot be
   * replayed even by two concurrent requests, and a failed verification does not leave it reusable
   * within the TTL window. The removal is synchronous (no await between get and delete), so there is
   * no time-of-check/time-of-use gap on Node's single-threaded loop.
   */
  private consumeChallenge(key: string): string | null {
    const entry = this.challenges.get(key);
    if (!entry) return null;
    this.challenges.delete(key);
    if (entry.expiresAt < Date.now()) return null;
    return entry.challenge;
  }

  private pruneExpiredChallenges(): void {
    const now = Date.now();
    for (const [key, entry] of this.challenges) {
      if (entry.expiresAt < now) this.challenges.delete(key);
    }
  }

  async generateRegistrationOptions(userId: string, username: string) {
    const existingPasskeys = await this.prisma.passkey.findMany({
      where: { userId },
    });

    const options = await generateRegistrationOptions({
      rpName: this.rpName,
      rpID: this.rpId,
      userID: new TextEncoder().encode(userId),
      userName: username,
      attestationType: 'none',
      excludeCredentials: existingPasskeys.map((p) => ({
        id: p.credentialId,
        transports: p.transports as any[],
      })),
      authenticatorSelection: {
        residentKey: 'required',
        userVerification: 'preferred',
      },
    });

    this.storeChallenge(`register:${userId}`, options.challenge);
    return options;
  }

  async verifyRegistration(
    userId: string,
    response: RegistrationResponseJSON,
  ): Promise<Awaited<ReturnType<typeof verifyRegistrationResponse>>> {
    const expectedChallenge = this.consumeChallenge(`register:${userId}`);
    if (!expectedChallenge) throw new Error('No challenge found');

    const verification = await verifyRegistrationResponse({
      response,
      expectedChallenge,
      expectedOrigin: this.origin,
      expectedRPID: this.rpId,
    });

    if (!verification.verified || !verification.registrationInfo) {
      throw new Error('Registration verification failed');
    }

    const { credential } = verification.registrationInfo;

    await this.prisma.passkey.create({
      data: {
        userId,
        credentialId: credential.id,
        credentialPublicKey: Buffer.from(credential.publicKey),
        counter: BigInt(credential.counter),
        transports: (response.response.transports as string[]) ?? [],
      },
    });

    return verification;
  }

  /**
   * Options for a passkey login. They do not depend on who signs in: the browser offers the passkeys
   * it knows for this site. Asking for a username first would tell which accounts exist.
   */
  async generateAuthenticationOptions() {
    const options = await generateAuthenticationOptions({
      rpID: this.rpId,
      allowCredentials: [],
      userVerification: 'preferred',
    });
    this.storeChallenge(`login:${options.challenge}`, options.challenge);
    return options;
  }

  /**
   * Verify a passkey login and return whose passkey it is. Every failure gives the same error, so
   * that it does not tell whether a passkey is known here.
   */
  async verifyAuthentication(response: AuthenticationResponseJSON): Promise<string> {
    try {
      return await this.checkAuthentication(response);
    } catch (err) {
      this.logger.warn(`Passkey login failed: ${err instanceof Error ? err.message : err}`);
      throw withCode(new UnauthorizedException('Passkey login failed'), 'PASSKEY_LOGIN_FAILED');
    }
  }

  private async checkAuthentication(response: AuthenticationResponseJSON): Promise<string> {
    // The challenge in the response only serves to look up the one that we issued and stored.
    const challenge = parseClientChallenge(response.response.clientDataJSON);
    const expectedChallenge = challenge && this.consumeChallenge(`login:${challenge}`);
    if (!expectedChallenge) throw new Error('No challenge found');

    const passkey = await this.prisma.passkey.findUnique({
      where: { credentialId: String(response.id) },
    });
    if (!passkey) throw new Error('Passkey not found');

    const verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin: this.origin,
      expectedRPID: this.rpId,
      credential: {
        id: passkey.credentialId,
        publicKey: passkey.credentialPublicKey,
        counter: Number(passkey.counter),
        transports: passkey.transports as any[],
      },
    });
    if (!verification.verified) throw new Error('Signature not valid');

    await this.prisma.passkey.update({
      where: { id: passkey.id },
      data: { counter: BigInt(verification.authenticationInfo.newCounter) },
    });
    return passkey.userId;
  }

  async listPasskeys(userId: string) {
    const passkeys = await this.prisma.passkey.findMany({
      where: { userId },
      select: { id: true, name: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    });
    return passkeys;
  }

  async deletePasskey(userId: string, passkeyId: string) {
    const passkey = await this.prisma.passkey.findUnique({ where: { id: passkeyId } });
    if (!passkey) throw withCode(new NotFoundException('Passkey not found'), 'PASSKEY_NOT_FOUND');
    if (passkey.userId !== userId) throw new ForbiddenException('Not your passkey');
    await this.prisma.passkey.delete({ where: { id: passkeyId } });
  }
}
