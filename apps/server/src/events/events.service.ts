import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';

const CHANNEL_PREFIX = 'bunker46:user:';

/** Every open page of the web interface has one stream, so this leaves room for many tabs and devices. */
const MAX_STREAMS_PER_USER = 20;

@Injectable()
export class EventsService implements OnModuleDestroy {
  private readonly logger = new Logger(EventsService.name);
  private publisher: Redis | null = null;
  /** One connection for all streams: a connection that subscribes cannot be used for anything else. */
  private subscriber: Redis | null = null;
  private readonly listeners = new Map<string, Set<() => void>>();

  constructor() {
    const url = process.env['REDIS_URL'];
    if (url) {
      try {
        this.publisher = new Redis(url, { maxRetriesPerRequest: null });
        this.logger.log('Redis connected for events');
      } catch (err) {
        this.logger.warn(`Redis connection failed: ${err}`);
      }
    }
  }

  async onModuleDestroy() {
    this.subscriber?.disconnect();
    if (this.publisher) {
      await this.publisher.quit();
    }
  }

  channelForUser(userId: string): string {
    return `${CHANNEL_PREFIX}${userId}:activity`;
  }

  async publishUserActivity(userId: string): Promise<void> {
    if (!this.publisher) return;
    try {
      const channel = this.channelForUser(userId);
      await this.publisher.publish(channel, JSON.stringify({ type: 'activity', ts: Date.now() }));
    } catch (err) {
      this.logger.warn(`Failed to publish activity: ${err}`);
    }
  }

  isAvailable(): boolean {
    return this.publisher != null;
  }

  /** Whether the user can open one more stream. */
  hasRoomFor(userId: string): boolean {
    return (this.listeners.get(this.channelForUser(userId))?.size ?? 0) < MAX_STREAMS_PER_USER;
  }

  subscribeUserActivity(userId: string, onMessage: () => void): (() => void) | null {
    const subscriber = this.getSubscriber();
    if (!subscriber) return null;
    const channel = this.channelForUser(userId);
    const listeners = this.listeners.get(channel) ?? new Set();
    if (listeners.size === 0) {
      this.listeners.set(channel, listeners);
      subscriber
        .subscribe(channel)
        .catch((err) => this.logger.warn(`Redis subscribe failed: ${err}`));
    }
    listeners.add(onMessage);
    return () => {
      if (!listeners.delete(onMessage) || listeners.size > 0) return;
      this.listeners.delete(channel);
      subscriber
        .unsubscribe(channel)
        .catch((err) => this.logger.warn(`Redis unsubscribe failed: ${err}`));
    };
  }

  private getSubscriber(): Redis | null {
    if (!this.subscriber && this.publisher) {
      this.subscriber = this.publisher.duplicate();
      this.subscriber.on('message', (channel) => {
        for (const listener of this.listeners.get(channel) ?? []) listener();
      });
    }
    return this.subscriber;
  }
}
