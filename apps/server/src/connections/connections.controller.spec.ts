import 'reflect-metadata';
import { beforeEach, describe, it, expect, vi } from 'vitest';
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

  describe('key labels', () => {
    const req = { user: { sub: 'user-1' } } as never;
    const service = { addNsecKey: vi.fn(), updateNsecKeyLabel: vi.fn() };
    const controller = new ConnectionsController(service as never, {} as never);
    const add = (label?: unknown) =>
      controller.addNsecKey(req, { nsecHex: 'nsec', publicKey: 'pub', label });
    const rename = (label?: unknown) => controller.updateNsecKeyLabel(req, 'key-1', { label });

    beforeEach(() => vi.clearAllMocks());

    it.each([
      ['trimmed', '  My Key  ', 'My Key'],
      ['of 100 characters after trimming', ` ${'x'.repeat(100)} `, 'x'.repeat(100)],
    ])('should store a label %s on create and rename', async (_name, label, stored) => {
      await add(label);
      expect(service.addNsecKey).toHaveBeenCalledWith('user-1', 'nsec', 'pub', stored);
      await rename(label);
      expect(service.updateNsecKeyLabel).toHaveBeenCalledWith('key-1', 'user-1', stored);
    });

    it.each([
      ['empty', ''],
      ['only whitespace', '   '],
      ['longer than 100 characters', 'x'.repeat(101)],
      ['not a string', 1],
    ])('should answer 400 to a label that is %s on create and rename', async (_name, label) => {
      await expect(add(label)).rejects.toThrow(BadRequestException);
      await expect(rename(label)).rejects.toThrow(BadRequestException);
      expect(service.addNsecKey).not.toHaveBeenCalled();
      expect(service.updateNsecKeyLabel).not.toHaveBeenCalled();
    });

    it('should default a missing label on create, but not on rename', async () => {
      await add();
      expect(service.addNsecKey).toHaveBeenCalledWith('user-1', 'nsec', 'pub', 'Default Key');
      await expect(rename()).rejects.toThrow(BadRequestException);
      await expect(controller.updateNsecKeyLabel(req, 'key-1')).rejects.toThrow(
        BadRequestException,
      );
    });
  });
});
