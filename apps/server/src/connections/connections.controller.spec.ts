import 'reflect-metadata';
import { describe, it, expect, vi } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { ConnectionsController } from './connections.controller.js';
import { ConnectionsService } from './connections.service.js';

describe('ConnectionsController', () => {
  describe('addNsecKey', () => {
    it.each([
      ['no body', undefined],
      ['an empty body', {}],
    ])('should answer 400 to %s', async (_name, body) => {
      const create = vi.fn();
      const service = new ConnectionsService(
        { nsecKey: { create } } as never,
        { encrypt: vi.fn() } as never,
        {} as never,
      );
      const controller = new ConnectionsController(service, {} as never);

      await expect(
        controller.addNsecKey({ user: { sub: 'user-1' } } as never, body),
      ).rejects.toThrow(BadRequestException);
      expect(create).not.toHaveBeenCalled();
    });
  });
});
