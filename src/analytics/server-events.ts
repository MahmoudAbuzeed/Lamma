import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Product events the server records itself, for things no table keeps: a
 * refused quota, a freeze spent, a call joined. They share `ClientEvent` with
 * the app's events under a prefix the ingest route refuses, so a client can
 * never forge one. The monetization report reads them.
 */
export const SERVER_EVENT_PREFIX = 'srv.';

export type ServerEvent =
  | 'ai_call'
  | 'ai_draft_quota'
  | 'private_pack_cap'
  | 'streak_freeze_used'
  | 'streak_lost'
  | 'call_join'
  | 'room_seats_full'
  | 'phone_code_sent'
  | 'head_to_head_reset';

const logger = new Logger('ServerEvents');

/** Fire and forget: a failed write is logged and never reaches the caller. */
export function recordServerEvent(
  prisma: Pick<PrismaService, 'clientEvent'>,
  name: ServerEvent,
  userId: string | null,
  props: Record<string, unknown> = {},
): void {
  try {
    void prisma.clientEvent
      .create({
        data: {
          userId,
          name: `${SERVER_EVENT_PREFIX}${name}`,
          props: props as Prisma.InputJsonValue,
          ts: new Date(),
        },
      })
      .catch((err: Error) => logger.warn(`${name}: ${err.message}`));
  } catch (err) {
    logger.warn(`${name}: ${(err as Error).message}`);
  }
}
