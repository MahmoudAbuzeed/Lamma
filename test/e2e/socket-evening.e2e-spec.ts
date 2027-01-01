import type { Prisma } from '@prisma/client';
import * as rules from '../../src/match/evening/evening';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, setFlags, signUp } from '../kit/actors';
import { seedGamePacks } from '../kit/content';
import {
  closeAll,
  eventsOf,
  fastPhases,
  OpenRoom,
  openRoom,
  quiesce,
} from '../kit/live';
import type { GameClient } from '../kit/socket';

/** Socket-only suite: the REST routes it touches are declared by rooms/boards files. */
export const COVERS: string[] = [];

type Json = Record<string, any>;

const GAMES = [
  'game_where_is_it',
  'game_hidden_picture',
  'game_quick_eye',
  'game_spot_difference',
  'game_memory_pairs',
  'game_draw_guess',
];

describe('a night of four games (e2e)', () => {
  let t: TestApp;
  let admin: Actor;
  let restorePhases: () => void;
  const clock = rules as { BETWEEN_MS: number; SKIP_MS: number };
  const before = { ...clock };
  const seeded = new Map<string, Prisma.JsonObject>();
  const open: GameClient[] = [];

  /** `setFlags` writes each switch through the admin API, which has a limit. */
  const flags = async (values: Record<string, boolean>) => {
    await resetThrottles(t);
    const restore = await setFlags(t, admin, values);
    return async () => {
      await resetThrottles(t);
      await restore();
    };
  };
  const only = (...on: string[]) =>
    flags(Object.fromEntries(GAMES.map((g) => [g, on.includes(g)])));
  async function room(size = 2) {
    const actors = await Promise.all(
      Array.from({ length: size }, () => signUp(t)),
    );
    const r = await openRoom(t, actors[0], actors.slice(1));
    open.push(...r.clients);
    return { r, actors, clients: r.clients };
  }
  const begin = (r: OpenRoom, by = 0) =>
    r.clients[by].emit('room:start', { roomId: r.roomId, modeId: 'evening' });
  const night = (c: GameClient, when: (e: Json) => boolean) =>
    c.waitFor('room:evening', (p) => !!p.evening && when(p.evening as Json));
  const shared = ([a, b]: string[][]) => a.find((s) => b.includes(s))!;
  /** Takes every card of a Quick Eye match until somebody has won it. */
  async function win(c: GameClient, matchId: string) {
    for (let round = 0; ; round++) {
      const p = await c.waitFor(
        'match:phase',
        (e) =>
          e.matchId === matchId &&
          e.phase === 'BOARD_PLAY' &&
          e.board?.round === round,
      );
      await c.emit('match:board_move', {
        matchId,
        round,
        symbol: shared(p.board.cards as string[][]),
      });
      const s = await c.waitFor(
        'match:phase',
        (e) =>
          e.matchId === matchId &&
          e.phase === 'BOARD_RESULT' &&
          e.board?.round === round,
      );
      if (Object.values(s.board.scores as Json).includes(5)) return;
    }
  }

  beforeAll(async () => {
    t = await createTestApp();
    restorePhases = fastPhases();
    await seedGamePacks(t.prisma);
    admin = await asAdmin(t);
    clock.BETWEEN_MS = 1200;
    clock.SKIP_MS = 600;
    const times: Record<string, Json> = {
      'quick-eye': { playSeconds: 5, resultSeconds: 0.2 },
      'memory-pairs': { playSeconds: 1, resultSeconds: 0.2 },
    };
    for (const [slug, board] of Object.entries(times)) {
      const mode = await t.prisma.mode.findUniqueOrThrow({ where: { slug } });
      const was = mode.rules as Prisma.JsonObject;
      seeded.set(slug, was);
      await t.prisma.mode.update({
        where: { slug },
        data: {
          rules: { ...was, board: { ...(was.board as object), ...board } },
        },
      });
    }
  });
  afterAll(async () => {
    closeAll(...open);
    for (const [slug, was] of seeded)
      await t.prisma.mode.update({ where: { slug }, data: { rules: was } });
    Object.assign(clock, before);
    await quiesce(t);
    restorePhases();
    await t.close();
  });

  it('runs one game after another with one table, by itself and by the host', async () => {
    const restore = await only('game_quick_eye', 'game_memory_pairs');
    try {
      const { r, actors, clients } = await room();
      const [host, friend] = clients;
      expect(await begin(r, 1)).toMatchObject({ ok: false });
      const ack = await begin(r);
      expect(ack).toMatchObject({ ok: true, matchId: expect.any(String) });
      const first = await night(friend, (e) => e.games[0].matchId);
      const games = first.evening.games as Json[];
      expect(games).toHaveLength(4);
      expect(new Set(games.map((g) => g.key)).size).toBe(2);
      expect(first).toMatchObject({
        roomId: r.roomId,
        serverNow: expect.any(Number),
        evening: { state: 'playing', idx: 0, table: [] },
      });

      const points: Record<string, number> = {};
      for (let i = 0; i < 4; i++) {
        const now = await night(
          friend,
          (e) => e.idx === i && e.state === 'playing' && e.games[i].matchId,
        );
        const matchId = now.evening.games[i].matchId as string;
        if (games[i].key === 'quick-eye') {
          await win(friend, matchId);
          points[actors[1].id] = (points[actors[1].id] ?? 0) + 5;
        } else {
          // The host alone finds nothing: the match ends by the host's hand.
          expect(await host.emit('match:end', { matchId })).toMatchObject({
            ok: true,
          });
        }
        const after = await night(
          friend,
          (e) => e.idx > i && ['between', 'done'].includes(e.state as string),
        );
        expect(after.evening.games[i].places).toBeTruthy();
        // The first time the host presses; after that it comes by itself.
        if (i === 0) {
          expect(
            await host.emit('room:evening', {
              roomId: r.roomId,
              action: 'next',
            }),
          ).toMatchObject({ ok: true, matchId: expect.any(String) });
        }
      }
      const end = (await night(friend, (e) => e.state === 'done')).evening;
      expect(end.idx).toBe(4);
      expect(end.table[0]).toMatchObject({
        userId: actors[1].id,
        points: points[actors[1].id],
        place: 1,
      });
      // None of its matches asks for a rematch, and each was played once.
      const played = (end.games as Json[]).map((g) => g.matchId as string);
      expect(new Set(played).size).toBe(4);
      expect(eventsOf(friend, 'match:started').map((m) => m.matchId)).toEqual(
        played,
      );

      // A player who comes back reads the night with the room.
      const back = await friend.emit('room:join', {
        roomId: r.roomId,
        inviteCode: r.code,
      });
      expect(JSON.stringify(back)).toContain(end.id);

      // Anything else the host starts puts the night away.
      const other = await host.emit('room:start', {
        roomId: r.roomId,
        modeId: 'quick-eye',
      });
      expect(other).toMatchObject({ ok: true });
      await friend.waitFor('room:evening', (p) => p.evening === null);
    } finally {
      await restore();
    }
  }, 120_000);

  it('plays the games of the shelf in it as well', async () => {
    const restore = await only('game_where_is_it', 'game_hidden_picture');
    try {
      const { r, clients } = await room();
      expect(await begin(r)).toMatchObject({ ok: true });
      const started = await clients[1].waitFor('match:started');
      expect(['where-is-it', 'hidden-picture']).toContain(started.mode.slug);
      expect(started.quiz.itemCount ?? started.items?.length ?? 5).toBe(5);
      await clients[0].emit('room:evening', {
        roomId: r.roomId,
        action: 'stop',
      });
      await clients[1].waitFor('room:evening', (p) => p.evening === null);
    } finally {
      await restore();
    }
  }, 60_000);

  it('is refused alone, switched off, by a guest of the room, and with no night on', async () => {
    const { r, clients } = await room();
    const ask = (who: number, body: Json) =>
      clients[who].emit('room:evening', { roomId: r.roomId, ...body });
    expect(await ask(0, { action: 'next' })).toMatchObject({
      ok: false,
      error: { code: 'EVENING_OVER' },
    });
    expect(await ask(1, { action: 'stop' })).toMatchObject({ ok: false });
    expect(await ask(0, { action: 'dance' })).toMatchObject({
      ok: false,
      error: { code: 'BAD_REQUEST' },
    });
    const restore = await flags({ room_evening: false });
    try {
      expect(await begin(r)).toMatchObject({
        ok: false,
        error: { code: 'EVENING_OFF' },
      });
    } finally {
      await restore();
    }
    const alone = await room(1);
    expect(await begin(alone.r)).toMatchObject({
      ok: false,
      error: { code: 'BOARD_PLAYERS' },
    });
    const state = await client(t, alone.actors[0]).get(
      `/rooms/${alone.r.roomId}`,
    );
    expect(state.status).toBe(200);
  });
});
