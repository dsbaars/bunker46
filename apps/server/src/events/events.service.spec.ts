import { EventEmitter } from 'node:events';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventsService } from './events.service.js';

describe('EventsService', () => {
  let service: EventsService;
  const originalEnv = process.env['REDIS_URL'];

  beforeEach(() => {
    delete process.env['REDIS_URL'];
    service = new EventsService();
  });

  afterEach(async () => {
    await service.onModuleDestroy();
    if (originalEnv !== undefined) process.env['REDIS_URL'] = originalEnv;
  });

  it('should return channel name for user', () => {
    expect(service.channelForUser('user-1')).toBe('bunker46:user:user-1:activity');
  });

  it('should not be available when REDIS_URL is not set', () => {
    expect(service.isAvailable()).toBe(false);
  });

  it('should no-op publishUserActivity when Redis not available', async () => {
    await expect(service.publishUserActivity('user-1')).resolves.toBeUndefined();
  });

  it('should return null from subscribeUserActivity when Redis not available', async () => {
    expect(await service.subscribeUserActivity('user-1', () => {})).toBeNull();
  });

  describe('with Redis', () => {
    const subscriber = Object.assign(new EventEmitter(), {
      subscribe: vi.fn().mockResolvedValue(1),
      unsubscribe: vi.fn().mockResolvedValue(0),
      disconnect: vi.fn(),
    });
    const publisher = { duplicate: vi.fn(() => subscriber), quit: vi.fn(), disconnect: vi.fn() };
    const channel = 'bunker46:user:u1:activity';

    beforeEach(() => {
      vi.clearAllMocks();
      subscriber.removeAllListeners();
      (service as unknown as { publisher: unknown }).publisher = publisher;
    });

    it('serves all streams over one connection, and only the user that an event is for', async () => {
      const [first, second, other] = [vi.fn(), vi.fn(), vi.fn()];
      const stopFirst = (await service.subscribeUserActivity('u1', first))!;
      const stopSecond = (await service.subscribeUserActivity('u1', second))!;
      await service.subscribeUserActivity('u2', other);
      expect(publisher.duplicate).toHaveBeenCalledOnce();
      expect(subscriber.subscribe).toHaveBeenCalledTimes(2);

      subscriber.emit('message', channel, '1');
      stopFirst();
      stopFirst();
      expect(subscriber.unsubscribe).not.toHaveBeenCalled();
      subscriber.emit('message', channel, '1');
      expect([first, second, other].map((fn) => fn.mock.calls.length)).toEqual([1, 2, 0]);

      stopSecond();
      expect(subscriber.unsubscribe).toHaveBeenCalledExactlyOnceWith(channel);
    });

    it('has room for 20 streams per user', async () => {
      const stops = await Promise.all(
        Array.from({ length: 20 }, () => service.subscribeUserActivity('u1', () => {})),
      );
      expect(service.hasRoomFor('u1')).toBe(false);
      expect(service.hasRoomFor('u2')).toBe(true);
      stops[0]!();
      expect(service.hasRoomFor('u1')).toBe(true);
    });

    it('fails all waiting streams when Redis refuses, and asks again for the next one', async () => {
      subscriber.subscribe.mockRejectedValueOnce(new Error('refused'));
      const results = await Promise.allSettled([
        service.subscribeUserActivity('u1', vi.fn()),
        service.subscribeUserActivity('u1', vi.fn()),
      ]);
      expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected']);

      const listener = vi.fn();
      await service.subscribeUserActivity('u1', listener);
      expect(subscriber.subscribe).toHaveBeenCalledTimes(2);
      subscriber.emit('message', channel, '1');
      expect(listener).toHaveBeenCalledOnce();
    });

    it('does not wait forever for a Redis that is down', async () => {
      vi.useFakeTimers();
      subscriber.subscribe.mockReturnValueOnce(new Promise(() => {}));
      const result = service.subscribeUserActivity('u1', vi.fn()).catch((err: Error) => err);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await result).toMatchObject({ message: 'No answer from Redis' });
      vi.useRealTimers();
    });
  });
});
