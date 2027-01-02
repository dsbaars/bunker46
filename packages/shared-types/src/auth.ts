import { z } from 'zod';
import { LANGUAGES, type Language } from './language.js';

export const LoginRequestSchema = z.object({
  username: z.string().min(3).max(64),
  password: z.string().min(8).max(128),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const RegisterRequestSchema = z.object({
  username: z.string().min(3).max(64),
  password: z.string().min(8).max(128),
});
export type RegisterRequest = z.infer<typeof RegisterRequestSchema>;

export const TotpVerifySchema = z.object({
  code: z.string().length(6),
});
export type TotpVerify = z.infer<typeof TotpVerifySchema>;

export const AuthTokensSchema = z.object({
  accessToken: z.string(),
  /**
   * @deprecated The refresh token is delivered as an httpOnly cookie and is no longer returned in
   * the response body. This optional field is retained only for backward-compatible typing.
   */
  refreshToken: z.string().optional(),
});
export type AuthTokens = z.infer<typeof AuthTokensSchema>;

export interface UserProfileDto {
  id: string;
  username: string;
  totpEnabled: boolean;
  /** Recovery codes that have not been used yet. */
  recoveryCodesLeft: number;
  passkeysCount: number;
  createdAt: string;
}

/** `locale` writes dates as is usual in the user's language and region. */
export const DATE_FORMATS = ['locale', 'MM/DD/YYYY', 'DD/MM/YYYY', 'YYYY-MM-DD'] as const;
export const TIME_FORMATS = ['12h', '24h'] as const;

export const LanguageSchema = z.enum(LANGUAGES);

export interface UserSettingsDto {
  dateFormat: string;
  timeFormat: string;
  /** Null until the user chooses one. The web interface then follows the browser. */
  language: Language | null;
}

export const UpdateUserSettingsSchema = z.object({
  dateFormat: z.enum(DATE_FORMATS).optional(),
  timeFormat: z.enum(TIME_FORMATS).optional(),
  language: LanguageSchema.optional(),
});
export type UpdateUserSettings = z.infer<typeof UpdateUserSettingsSchema>;
