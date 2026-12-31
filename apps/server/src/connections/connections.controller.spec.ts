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

  describe('permissions', () => {
    const req = { user: { sub: 'user-1' } } as never;
    const service = {
      createConnection: vi.fn().mockResolvedValue({ id: 'conn-1' }),
      requestPermissions: vi.fn(),
      setPermissions: vi.fn(),
      approveRequests: vi.fn(),
      getConnection: vi.fn(),
    };
    const controller = new ConnectionsController(service as never, { syncUser: vi.fn() } as never);
    const create = (body: { permissions?: unknown; perms?: string }) =>
      controller.create(req, { nsecKeyId: 'key-1', clientPubkey: 'client', ...body });
    const seed = () => service.createConnection.mock.calls[0]?.[4];

    beforeEach(() => vi.clearAllMocks());

    it.each([[[]], [[{ method: 'sign_event', kind: 1 }, { method: 'nip44_decrypt' }]]])(
      'should grant exactly the permissions the operator confirmed: %j',
      async (permissions) => {
        await create({ permissions, perms: 'nip04_decrypt' });
        expect(seed()).toEqual(permissions);
        expect(service.requestPermissions).not.toHaveBeenCalled();
      },
    );

    it('should only request the permissions from the app when the operator confirmed none', async () => {
      await create({ perms: 'sign_event,nip44_decrypt,unknown' });
      expect(seed()).toBeUndefined();
      expect(service.requestPermissions).toHaveBeenCalledWith('conn-1', [
        { method: 'sign_event' },
        { method: 'nip44_decrypt' },
      ]);
      expect(service.setPermissions).not.toHaveBeenCalled();
    });

    it.each([
      { permissions: null },
      { permissions: 'sign_event' },
      { permissions: [{ method: 'unknown' }] },
      { permissions: [{ method: 'sign_event', kind: null }] },
    ])('should answer 400 to %j without creating a connection', async (body) => {
      await expect(create(body)).rejects.toThrow(BadRequestException);
      expect(service.createConnection).not.toHaveBeenCalled();
    });

    it('should approve the listed requests', async () => {
      const permissions = [{ method: 'sign_event', kind: 1 }, { method: 'nip44_decrypt' }];
      await controller.approvePermissionRequests(req, 'conn-1', { permissions });
      expect(service.approveRequests).toHaveBeenCalledWith('conn-1', 'user-1', permissions);
    });

    it.each([undefined, {}, { permissions: [] }, { permissions: [{ method: 'unknown' }] }])(
      'should answer 400 when asked to approve %j',
      async (body) => {
        await expect(
          controller.approvePermissionRequests(req, 'conn-1', body as never),
        ).rejects.toThrow(BadRequestException);
        expect(service.approveRequests).not.toHaveBeenCalled();
      },
    );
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
