import { describe, it, expect, beforeEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { type HttpException, UnauthorizedException } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { EventsController } from './events.controller.js';
import type { EventsService } from './events.service.js';
import type { JwtService } from '@nestjs/jwt';

describe('EventsController.stream — TOTP enforcement', () => {
  let controller: EventsController;
  let eventsService: {
    isAvailable: ReturnType<typeof vi.fn>;
    hasRoomFor: ReturnType<typeof vi.fn>;
    subscribeUserActivity: ReturnType<typeof vi.fn>;
  };
  let jwtService: { verifyAsync: ReturnType<typeof vi.fn> };

  const req = { headers: { authorization: 'Bearer token' } } as unknown as FastifyRequest;
  const makeReply = () =>
    ({ status: vi.fn().mockReturnThis(), send: vi.fn() }) as unknown as FastifyReply;

  beforeEach(() => {
    eventsService = {
      isAvailable: vi.fn().mockReturnValue(false),
      hasRoomFor: vi.fn().mockReturnValue(true),
      subscribeUserActivity: vi.fn(),
    };
    jwtService = { verifyAsync: vi.fn() };
    controller = new EventsController(
      eventsService as unknown as EventsService,
      jwtService as unknown as JwtService,
    );
  });

  it('rejects a pre-TOTP partial token', async () => {
    jwtService.verifyAsync.mockResolvedValue({ sub: 'u1', totpEnabled: true, totpVerified: false });
    await expect(controller.stream(req, makeReply())).rejects.toThrow(UnauthorizedException);
    expect(eventsService.isAvailable).not.toHaveBeenCalled();
  });

  it('allows a fully verified token (proceeds past the TOTP check)', async () => {
    jwtService.verifyAsync.mockResolvedValue({ sub: 'u1', totpEnabled: true, totpVerified: true });
    const reply = makeReply();
    await controller.stream(req, reply);
    // Redis disabled in this test → it gets past the TOTP gate and returns the 503 notice.
    expect(eventsService.isAvailable).toHaveBeenCalled();
    expect(reply.status).toHaveBeenCalledWith(503);
  });

  it('allows an account without TOTP enabled', async () => {
    jwtService.verifyAsync.mockResolvedValue({ sub: 'u1', totpEnabled: false, totpVerified: true });
    const reply = makeReply();
    await controller.stream(req, reply);
    expect(reply.status).toHaveBeenCalledWith(503);
  });

  it('does not accept a token in the URL', async () => {
    const withQuery = { headers: {}, query: { access_token: 'token' } };
    await expect(
      controller.stream(withQuery as unknown as FastifyRequest, makeReply()),
    ).rejects.toThrow('Missing access token');
  });

  it('refuses a user who has too many streams open', async () => {
    jwtService.verifyAsync.mockResolvedValue({ sub: 'u1' });
    eventsService.isAvailable.mockReturnValue(true);
    eventsService.hasRoomFor.mockReturnValue(false);
    const error = await controller.stream(req, makeReply()).catch((e: unknown) => e);
    expect((error as HttpException).getStatus()).toBe(429);
    expect(eventsService.subscribeUserActivity).not.toHaveBeenCalled();
  });

  it('stops listening and sending when the client leaves', async () => {
    vi.useFakeTimers();
    jwtService.verifyAsync.mockResolvedValue({ sub: 'u1' });
    eventsService.isAvailable.mockReturnValue(true);
    const unsubscribe = vi.fn();
    eventsService.subscribeUserActivity.mockResolvedValue(unsubscribe);
    const raw = Object.assign(new EventEmitter(), { write: vi.fn(), writeHead: vi.fn() });
    await controller.stream(req, { raw } as unknown as FastifyReply);
    vi.advanceTimersByTime(25_000);
    expect(raw.write.mock.calls).toEqual([['data: connected\n\n'], [': heartbeat\n\n']]);
    raw.emit('close');
    vi.advanceTimersByTime(60_000);
    expect(raw.write).toHaveBeenCalledTimes(2);
    expect(unsubscribe).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it('reports an error that a client tries again after, when Redis refuses', async () => {
    jwtService.verifyAsync.mockResolvedValue({ sub: 'u1' });
    eventsService.isAvailable.mockReturnValue(true);
    eventsService.subscribeUserActivity.mockRejectedValue(new Error('refused'));
    const raw = { write: vi.fn(), writeHead: vi.fn() };
    const error = await controller
      .stream(req, { raw } as unknown as FastifyReply)
      .catch((e: unknown) => e);
    expect((error as HttpException).getStatus()).toBe(502);
    expect(raw.writeHead).not.toHaveBeenCalled();
  });

  it('stops listening when the client left before Redis answered', async () => {
    jwtService.verifyAsync.mockResolvedValue({ sub: 'u1' });
    eventsService.isAvailable.mockReturnValue(true);
    const unsubscribe = vi.fn();
    eventsService.subscribeUserActivity.mockResolvedValue(unsubscribe);
    const raw = { destroyed: true, write: vi.fn(), writeHead: vi.fn() };
    await controller.stream(req, { raw } as unknown as FastifyReply);
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(raw.writeHead).not.toHaveBeenCalled();
  });
});
