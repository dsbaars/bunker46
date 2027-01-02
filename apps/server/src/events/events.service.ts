import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';

const CHANNEL_PREFIX = 'bunker46:user:';

/** Every open page of the web interface has one stream, so this leaves room for many tabs and devices. */
const MAX_STREAMS_PER_USER = 20;

/** Without a connection to Redis, a command waits until there is one. */
const SUBSCRIBE_TIMEOUT_MS = 5_000;

interface Subscription {
  listeners: Set<() => void>;
  /** Settles when Redis has answered. Shared by all listeners. */
  ready: Promise<unknown>;
}

async function withTimeout(command: Promise<unknown>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('No answer from Redis')), SUBSCRIBE_TIMEOUT_MS);
  });
  try {
    await Promise.race([command, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

@Injectable()
export class EventsService implements OnModuleDestroy {
  private readonly logger = new Logger(EventsService.name);
  private publisher: Redis | null = null;
  /** One connection for all streams: a connection that subscribes cannot be used for anything else. */
  private subscriber: Redis | null = null;
  private readonly subscriptions = new Map<string, Subscription>();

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
    return (
      (this.subscriptions.get(this.channelForUser(userId))?.listeners.size ?? 0) <
      MAX_STREAMS_PER_USER
    );
  }

  /**
   * Call `onMessage` for each activity of a user. Resolves when Redis has confirmed it, to a function
   * that stops it, or to null without Redis. Rejects when Redis does not confirm it: a stream that gets
   * no events must not look connected.
   */
  async subscribeUserActivity(userId: string, onMessage: () => void): Promise<(() => void) | null> {
    const subscriber = this.getSubscriber();
    if (!subscriber) return null;
    const channel = this.channelForUser(userId);
    let subscription = this.subscriptions.get(channel);
    if (!subscription) {
      subscription = { listeners: new Set(), ready: withTimeout(subscriber.subscribe(channel)) };
      this.subscriptions.set(channel, subscription);
    }
    const { listeners, ready } = subscription;
    listeners.add(onMessage);
    const stop = () => {
      if (!listeners.delete(onMessage) || listeners.size > 0) return;
      this.subscriptions.delete(channel);
      subscriber
        .unsubscribe(channel)
        .catch((err) => this.logger.warn(`Redis unsubscribe failed: ${err}`));
    };
    try {
      await ready;
    } catch (err) {
      this.logger.warn(`Redis subscribe failed: ${err}`);
      stop();
      throw err;
    }
    return stop;
  }

  private getSubscriber(): Redis | null {
    if (!this.subscriber && this.publisher) {
      this.subscriber = this.publisher.duplicate();
      this.subscriber.on('message', (channel) => {
        for (const listener of this.subscriptions.get(channel)?.listeners ?? []) listener();
      });
    }
    return this.subscriber;
  }
}
