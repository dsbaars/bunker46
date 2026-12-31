import { describe, expect, it } from 'vitest';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { withCode } from './with-code.js';

describe('withCode', () => {
  it('keeps the class, status and message', () => {
    const error = withCode(new UnauthorizedException('Invalid credentials'), 'INVALID_CREDENTIALS');
    expect(error).toBeInstanceOf(UnauthorizedException);
    expect(error.getStatus()).toBe(401);
    expect(error.message).toBe('Invalid credentials');
    expect(error.getResponse()).toEqual({
      statusCode: 401,
      error: 'Unauthorized',
      message: 'Invalid credentials',
      code: 'INVALID_CREDENTIALS',
    });
  });

  it('keeps the fields of a validation error', () => {
    const error = new BadRequestException({ username: ['Too short'] });
    expect(withCode(error, 'CREDENTIALS_FORMAT').getResponse()).toEqual({
      username: ['Too short'],
      code: 'CREDENTIALS_FORMAT',
    });
  });
});
