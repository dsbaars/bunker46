import { Injectable } from '@nestjs/common';
import { generateSecret, generateURI, verifySync } from 'otplib';
import { EncryptionService } from '../common/crypto/encryption.service.js';
import { UsersService } from '../users/users.service.js';
import { generateRecoveryCodes } from './recovery-codes.js';
import * as QRCode from 'qrcode';

@Injectable()
export class TotpService {
  constructor(
    private readonly encryption: EncryptionService,
    private readonly usersService: UsersService,
  ) {}

  generateSecret(): string {
    return generateSecret();
  }

  generateOtpauthUrl(secret: string, username: string): string {
    return generateURI({ issuer: 'Bunker46', label: username, secret });
  }

  async generateQrDataUrl(otpauthUrl: string): Promise<string> {
    return QRCode.toDataURL(otpauthUrl);
  }

  verifyToken(encryptedSecret: string, token: string): boolean {
    const secret = this.encryption.decrypt(encryptedSecret);
    const result = verifySync({ token, secret });
    return result.valid;
  }

  /** Returns the recovery codes. This is the only time they can be shown. */
  async enableTotp(userId: string, secret: string): Promise<string[]> {
    const encryptedSecret = this.encryption.encrypt(secret);
    const { codes, hashes } = generateRecoveryCodes(userId);
    await this.usersService.updateTotpSecret(userId, encryptedSecret, hashes);
    return codes;
  }

  /** Replace the recovery codes. The old ones stop working. */
  async regenerateRecoveryCodes(userId: string): Promise<string[]> {
    const { codes, hashes } = generateRecoveryCodes(userId);
    await this.usersService.replaceRecoveryCodes(userId, hashes);
    return codes;
  }
}
