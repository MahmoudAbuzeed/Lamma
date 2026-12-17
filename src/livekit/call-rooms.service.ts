import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RoomServiceClient, TrackSource } from 'livekit-server-sdk';

/**
 * A moderator watching a room joins its call under an identity with this
 * prefix (`watch-<userId>-<nonce>`), never their user id: nothing that mirrors
 * the call to the room may show it.
 */
export const WATCH_IDENTITY_PREFIX = 'watch-';

export function isWatchIdentity(identity: string | null | undefined): boolean {
  return !!identity && identity.startsWith(WATCH_IDENTITY_PREFIX);
}

/**
 * Who is in a room's LiveKit call and what they may publish there.
 *
 * A LiveKit token only opens the door: once connected, a participant stays
 * until someone removes them. Room membership is the truth, so a member who
 * leaves, is kicked or loses the right to speak is taken out here rather than
 * trusted to hang up.
 *
 * Depends on configuration alone, so RoomService can use it (LivekitService
 * itself depends on RoomService).
 */
@Injectable()
export class CallRoomsService {
  readonly client: RoomServiceClient | null;

  constructor(config: ConfigService) {
    const url = config.get<string>('LIVEKIT_URL') || '';
    const key = config.get<string>('LIVEKIT_API_KEY') || '';
    const secret = config.get<string>('LIVEKIT_API_SECRET') || '';
    this.client =
      url && key && secret
        ? new RoomServiceClient(url.replace(/^ws/, 'http'), key, secret)
        : null;
  }

  /** Whether this server has a LiveKit to send calls to. */
  isConfigured(): boolean {
    return this.client !== null;
  }

  roomName(roomId: string): string {
    return `room-${roomId}`;
  }

  /** Takes one member out of the call. Not being in it is the usual case. */
  async remove(roomId: string, userId: string): Promise<void> {
    if (!this.client) return;
    await this.client
      .removeParticipant(this.roomName(roomId), userId)
      .catch(() => undefined);
  }

  /** Ends the call for everyone in it. */
  async close(roomId: string): Promise<void> {
    if (!this.client) return;
    await this.client.deleteRoom(this.roomName(roomId)).catch(() => undefined);
  }

  /**
   * Applies a role change to a member already in the call: a spectator stops
   * publishing at once, a new player can unmute without rejoining.
   */
  async setPublish(
    roomId: string,
    userId: string,
    opts: { canPublish: boolean; video: boolean },
  ): Promise<void> {
    if (!this.client) return;
    await this.client
      .updateParticipant(this.roomName(roomId), userId, {
        permission: {
          canSubscribe: true,
          canPublish: opts.canPublish,
          canPublishData: false,
          canUpdateMetadata: false,
          canPublishSources:
            opts.canPublish && opts.video ? [] : [TrackSource.MICROPHONE],
        },
      })
      .catch(() => undefined);
  }

  /**
   * Aflam: the member on stage keeps the camera and loses the microphone
   * (LiveKit unpublishes the track at once) until `setPublish` gives it back.
   */
  async silence(roomId: string, userId: string): Promise<void> {
    if (!this.client) return;
    await this.client
      .updateParticipant(this.roomName(roomId), userId, {
        permission: {
          canSubscribe: true,
          canPublish: true,
          canPublishData: false,
          canUpdateMetadata: false,
          canPublishSources: [TrackSource.CAMERA],
        },
      })
      .catch(() => undefined);
  }
}
