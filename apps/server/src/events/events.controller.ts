import {
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { EventsService } from './events.service.js';

/** Shorter than the time after which proxies usually close a silent connection (60 s in nginx). */
const HEARTBEAT_MS = 25_000;

@Controller('api/events')
export class EventsController {
  constructor(
    private readonly eventsService: EventsService,
    private readonly jwtService: JwtService,
  ) {}

  @Get('stream')
  async stream(
    @Req() req: FastifyRequest,
    @Res({ passthrough: false }) reply: FastifyReply,
  ): Promise<void> {
    // Only from the header: a token in the URL ends up in the logs of proxies.
    const token = req.headers.authorization?.replace(/^Bearer\s+/i, '');
    if (!token) {
      throw new UnauthorizedException('Missing access token');
    }
    let payload: { sub: string; totpEnabled?: boolean; totpVerified?: boolean };
    try {
      payload = (await this.jwtService.verifyAsync(token, { algorithms: ['HS256'] })) as {
        sub: string;
        totpEnabled?: boolean;
        totpVerified?: boolean;
      };
    } catch {
      throw new UnauthorizedException('Invalid or expired token');
    }
    // Reject pre-TOTP partial tokens, mirroring TotpVerifiedGuard on the rest of the API.
    if (payload.totpEnabled === true && payload.totpVerified === false) {
      throw new UnauthorizedException('TOTP verification required');
    }
    const userId = payload.sub;
    if (!this.eventsService.isAvailable()) {
      reply.status(503).send({
        message: 'Real-time updates disabled (Redis not configured). Poll the API for updates.',
      });
      return;
    }
    if (!this.eventsService.hasRoomFor(userId)) {
      throw new HttpException('Too many open event streams', HttpStatus.TOO_MANY_REQUESTS);
    }
    const stream = reply.raw;
    let connected = false;
    let unsubscribe: (() => void) | null;
    try {
      unsubscribe = await this.eventsService.subscribeUserActivity(userId, () => {
        if (connected) stream.write('data: activity\n\n');
      });
    } catch {
      // Not 503, which tells the web interface that there is no Redis and no use in trying again.
      throw new HttpException('Event stream not available now', HttpStatus.BAD_GATEWAY);
    }
    if (!unsubscribe) {
      reply.status(503).send({ message: 'Events service unavailable' });
      return;
    }
    // The client left in the meantime, so there will be no 'close' event any more.
    if (stream.destroyed) {
      unsubscribe();
      return;
    }
    // A comment, which clients ignore.
    const heartbeat = setInterval(() => stream.write(': heartbeat\n\n'), HEARTBEAT_MS);
    stream.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
    stream.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    stream.write('data: connected\n\n');
    connected = true;
  }
}
