import { Injectable, Logger } from '@nestjs/common';
import type { Server } from 'socket.io';
import { RedisService } from '../redis/redis.service';

export type PresenceStatus = 'online' | 'in_room' | 'in_match' | 'offline';

export interface Presence {
  status: PresenceStatus;
  roomId?: string;
  matchId?: string;
  at: number;
}

const PRESENCE_TTL_SEC = 60;

/**
 * Holds the Socket.IO server (set by the gateway) so services on any task can
 * broadcast through the Redis adapter, and owns presence keys in Redis.
 */
@Injectable()
export class RealtimeService {
  private readonly logger = new Logger(RealtimeService.name);
  private server: Server | null = null;
  lastSocketCount = 0;

  constructor(private readonly redis: RedisService) {}

  attach(server: Server) {
    this.server = server;
  }

  get io(): Server | null {
    return this.server;
  }

  toRoom(roomId: string, event: string, payload: unknown) {
    this.server?.to(`room:${roomId}`).emit(event, payload);
  }

  toUser(userId: string, event: string, payload: unknown) {
    this.server?.to(`user:${userId}`).emit(event, payload);
  }

  /** One publish for several users; a socket in more than one of the rooms gets it once. */
  toUsers(userIds: string[], event: string, payload: unknown) {
    if (!userIds.length) return;
    this.server?.to(userIds.map((id) => `user:${id}`)).emit(event, payload);
  }

  async socketCount(): Promise<number> {
    if (!this.server) return 0;
    try {
      const sockets = await this.server.fetchSockets();
      return sockets.length;
    } catch {
      return 0;
    }
  }

  /**
   * Sockets that are in a room as members, on every task; null when it cannot
   * be told (no socket server here, or a task did not answer). A moderator
   * watching is in the room's channel without being a member.
   */
  async memberSockets(roomId: string): Promise<number | null> {
    if (!this.server) return null;
    try {
      const sockets = await this.server.in(`room:${roomId}`).fetchSockets();
      return sockets.filter(
        (s) => (s.data as { roomId?: string } | undefined)?.roomId === roomId,
      ).length;
    } catch {
      return null;
    }
  }

  // ─── Presence ─────────────────────────────────────────────────────

  async setPresence(userId: string, p: Omit<Presence, 'at'>): Promise<void> {
    const value: Presence = { ...p, at: Date.now() };
    await this.redis.client.set(
      `presence:${userId}`,
      JSON.stringify(value),
      'EX',
      PRESENCE_TTL_SEC,
    );
  }

  async touchPresence(userId: string): Promise<void> {
    await this.redis.client.expire(`presence:${userId}`, PRESENCE_TTL_SEC);
  }

  async clearPresence(userId: string): Promise<void> {
    await this.redis.client.del(`presence:${userId}`);
  }

  async presenceOf(userIds: string[]): Promise<Record<string, Presence>> {
    if (!userIds.length) return {};
    const values = await this.redis.client.mget(
      userIds.map((id) => `presence:${id}`),
    );
    const out: Record<string, Presence> = {};
    userIds.forEach((id, i) => {
      const v = values[i];
      out[id] = v ? (JSON.parse(v) as Presence) : { status: 'offline', at: 0 };
    });
    return out;
  }

  async isOnline(userId: string): Promise<boolean> {
    return (await this.redis.client.exists(`presence:${userId}`)) === 1;
  }
}
