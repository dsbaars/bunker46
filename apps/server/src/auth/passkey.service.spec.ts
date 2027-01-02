import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { UnauthorizedException } from '@nestjs/common';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import {
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import { PasskeyService } from './passkey.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';

vi.mock('@simplewebauthn/server', () => ({
  generateRegistrationOptions: vi.fn(),
  verifyRegistrationResponse: vi.fn(),
  generateAuthenticationOptions: vi.fn(),
  verifyAuthenticationResponse: vi.fn(),
}));

const ISSUED_CHALLENGE = 'server-issued-challenge-abc';
const CRED_ID = 'cred-1';

function buildAuthResponse(challenge: string): AuthenticationResponseJSON {
  const clientData = { type: 'webauthn.get', challenge, origin: 'http://localhost:5173' };
  const clientDataJSON = Buffer.from(JSON.stringify(clientData)).toString('base64url');
  return {
    id: CRED_ID,
    rawId: CRED_ID,
    type: 'public-key',
    clientExtensionResults: {},
    response: { clientDataJSON, authenticatorData: 'aa', signature: 'bb' },
  } as unknown as AuthenticationResponseJSON;
}

describe('PasskeyService — usernameless challenge handling', () => {
  let service: PasskeyService;
  let prisma: {
    passkey: { findUnique: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> };
  };

  beforeEach(() => {
    prisma = {
      passkey: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'pk-1',
          userId: 'user-1',
          credentialId: CRED_ID,
          credentialPublicKey: Buffer.from('pub'),
          counter: BigInt(0),
          transports: [],
        }),
        update: vi.fn().mockResolvedValue(undefined),
      },
    };
    service = new PasskeyService(prisma as unknown as PrismaService);

    vi.mocked(generateAuthenticationOptions).mockResolvedValue({
      challenge: ISSUED_CHALLENGE,
      allowCredentials: [],
    } as unknown as Awaited<ReturnType<typeof generateAuthenticationOptions>>);
    vi.mocked(verifyAuthenticationResponse).mockResolvedValue({
      verified: true,
      authenticationInfo: { newCounter: 5 },
    } as unknown as Awaited<ReturnType<typeof verifyAuthenticationResponse>>);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('rejects a challenge the server never issued (no trust in client-supplied challenge)', async () => {
    const response = buildAuthResponse('forged-challenge-never-issued');
    await expect(service.verifyAuthentication(response)).rejects.toThrow('Passkey login failed');
    expect(verifyAuthenticationResponse).not.toHaveBeenCalled();
  });

  it('verifies against the stored challenge for an issued (usernameless) ceremony', async () => {
    await service.generateAuthenticationOptions(); // stores ISSUED_CHALLENGE
    const response = buildAuthResponse(ISSUED_CHALLENGE);

    expect(await service.verifyAuthentication(response)).toBe('user-1');
    expect(verifyAuthenticationResponse).toHaveBeenCalledTimes(1);
    const arg = vi.mocked(verifyAuthenticationResponse).mock.calls[0][0];
    expect(arg.expectedChallenge).toBe(ISSUED_CHALLENGE);
  });

  it('rejects replay: a consumed challenge cannot be used again', async () => {
    await service.generateAuthenticationOptions();
    const response = buildAuthResponse(ISSUED_CHALLENGE);

    await service.verifyAuthentication(response); // first use succeeds and consumes it
    await expect(service.verifyAuthentication(response)).rejects.toThrow('Passkey login failed');
  });

  it('rejects an expired challenge', async () => {
    vi.useFakeTimers();
    await service.generateAuthenticationOptions();
    vi.advanceTimersByTime(5 * 60 * 1000 + 1); // past the 5 minute TTL
    const response = buildAuthResponse(ISSUED_CHALLENGE);
    await expect(service.verifyAuthentication(response)).rejects.toThrow('Passkey login failed');
  });

  it('gives the same answer for an unknown passkey, a bad signature and a broken response', async () => {
    const attempt = async (response: unknown) => {
      await service.generateAuthenticationOptions();
      const error = await service
        .verifyAuthentication(response as AuthenticationResponseJSON)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(UnauthorizedException);
      return (error as UnauthorizedException).getResponse();
    };
    const broken = await attempt(undefined);
    expect(broken).toMatchObject({ code: 'PASSKEY_LOGIN_FAILED' });

    vi.mocked(verifyAuthenticationResponse).mockRejectedValueOnce(new Error('Bad signature'));
    expect(await attempt(buildAuthResponse(ISSUED_CHALLENGE))).toEqual(broken);

    vi.mocked(verifyAuthenticationResponse).mockResolvedValueOnce({ verified: false } as never);
    expect(await attempt(buildAuthResponse(ISSUED_CHALLENGE))).toEqual(broken);

    prisma.passkey.findUnique.mockResolvedValueOnce(null);
    expect(await attempt(buildAuthResponse(ISSUED_CHALLENGE))).toEqual(broken);
    expect(prisma.passkey.update).not.toHaveBeenCalled();
  });
});
