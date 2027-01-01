import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, guest, setFlags, signUp } from '../kit/actors';
import { expectCode } from '../kit/content';
import { quiesce } from '../kit/live';
import { BOARD_FLAGS } from '../../src/boards/boards';
import { diffPhoto, diffPhotos } from '../../src/boards/differences';
import {
  DOODLES_A_GAME,
  doodles,
  drawWord,
  type Doodle,
} from '../../src/boards/draw';
import { memoryPairs } from '../../src/boards/memory';
import { BOARD_GAMES } from '../../src/mode/mode-rules';
import { RedisService } from '../../src/redis/redis.service';

export const COVERS = [
  'GET /boards/best',
  'POST /boards/{game}/plays',
  'POST /boards/plays/{id}/move',
  'POST /boards/plays/{id}/finish',
];

type Json = Record<string, any>;

describe('games with no quiz, alone (e2e)', () => {
  let t: TestApp;
  let admin: Actor;
  let player: Actor;

  const start = async (who: Actor, game: string) => {
    const res = await client(t, who).post(`/boards/${game}/plays`);
    expect(res.status).toBe(201);
    return res.body as Json;
  };
  const move = async (who: Actor, id: string, body: object) => {
    // A person is slower than this test: 10 a second is plenty for them.
    await resetThrottles(t);
    const res = await client(t, who).post(`/boards/plays/${id}/move`, body);
    expect(res.status).toBe(200);
    return res.body as Json;
  };
  const finish = (who: Actor, id: string, body: object = {}) =>
    client(t, who).post(`/boards/plays/${id}/finish`, body);
  const best = async (who: Actor) =>
    (await client(t, who).get('/boards/best')).body.best as Json;
  /** Edits a game in play, as time would. */
  const edit = async (id: string, change: (play: Json) => void) => {
    const redis = t.app.get(RedisService).client;
    const key = `board-play:${id}`;
    const play = JSON.parse((await redis.get(key))!) as Json;
    change(play);
    await redis.set(key, JSON.stringify(play), 'EX', 600);
  };
  const shared = ([a, b]: string[][]) => a.find((s) => b.includes(s))!;

  beforeAll(async () => {
    t = await createTestApp();
    [admin, player] = await Promise.all([asAdmin(t), signUp(t)]);
  });
  beforeEach(() => resetThrottles(t));
  afterAll(async () => {
    await quiesce(t);
    await t.close();
  });

  it('are on the shelf in a list of their own, so an older app never reads them', async () => {
    const res = await client(t, {}).get('/games');
    expect((res.body.boards as Json[]).map((b) => b.key)).toEqual([
      ...BOARD_GAMES,
    ]);
    for (const b of res.body.boards as Json[])
      expect(b).toEqual({
        key: b.key,
        mode: { id: expect.any(String), slug: b.key },
        solo: true,
        room: true,
        sets: [],
      });
    expect((res.body.games as Json[]).every((g) => g.quizId)).toBe(true);
    const modes = await client(t, {}).get('/modes');
    const slugs = (modes.body as Json[]).map((m) => m.slug);
    for (const key of BOARD_GAMES) expect(slugs).not.toContain(key);
  });

  it('a game whose switch is off is gone, and so is one nobody knows', async () => {
    const restore = await setFlags(t, admin, {
      [BOARD_FLAGS['quick-eye']]: false,
    });
    try {
      expectCode(
        await client(t, player).post('/boards/quick-eye/plays'),
        404,
        'BOARD_OFF',
      );
      const res = await client(t, {}).get('/games');
      expect((res.body.boards as Json[]).map((b) => b.key)).not.toContain(
        'quick-eye',
      );
    } finally {
      await restore();
    }
    expectCode(
      await client(t, player).post('/boards/chess/plays'),
      404,
      'BOARD_OFF',
    );
    expect((await client(t, {}).post('/boards/quick-eye/plays')).status).toBe(
      401,
    );
  });

  describe('Quick Eye', () => {
    it('scores the taps, keeps the best, and counts as a play', async () => {
      const who = await signUp(t);
      const play = await start(who, 'quick-eye');
      expect(play).toMatchObject({
        game: 'quick-eye',
        limitMs: 60_000,
        best: null,
      });
      const deals = play.deals as string[][][];
      const taps = [0, 1, 2, 3].map((i) => ({
        symbol: shared(deals[i]),
        at: 500 + i * 500,
      }));
      const done = await finish(who, play.playId, { taps });
      expect(done.status).toBe(200);
      expect(done.body).toMatchObject({
        score: 4,
        correct: 4,
        total: 4,
        previousBest: null,
        record: true,
        xp: 9,
      });
      expect(done.body.streak).toBeTruthy();
      expect(done.body.level).toBeTruthy();
      // Sent again, it answers the same and nothing is paid twice.
      const again = await finish(who, play.playId, { taps });
      expect(again.body).toMatchObject({ score: 4, xp: 9 });
      expect(
        await t.prisma.boardPlay.count({ where: { userId: who.id } }),
      ).toBe(1);
      expect(await best(who)).toEqual({ 'quick-eye': 4 });

      const second = await start(who, 'quick-eye');
      expect(second.best).toBe(4);
      const worse = await finish(who, second.playId, { taps: [] });
      expect(worse.body).toMatchObject({
        score: 0,
        xp: 0,
        previousBest: 4,
        record: false,
      });
      expect(await best(who)).toEqual({ 'quick-eye': 4 });
    });

    it('a list of taps longer than the time played is cut', async () => {
      const play = await start(player, 'quick-eye');
      const deals = play.deals as string[][][];
      const taps = deals.map((d, i) => ({
        symbol: shared(d),
        at: 400 + i * 600,
      }));
      const done = await finish(player, play.playId, { taps });
      expect(done.body.score).toBeGreaterThan(0);
      expect(done.body.score).toBeLessThan(12);
    });

    it("is nobody else's", async () => {
      const play = await start(player, 'quick-eye');
      expectCode(
        await finish(await guest(t), play.playId, { taps: [] }),
        404,
        'BOARD_PLAY_OVER',
      );
    });
  });

  describe('Spot the difference', () => {
    const at = ({ x, y }: { x: number; y: number }) => ({ x, y });

    it('never says where the changes are, and judges each tap', async () => {
      const who = await guest(t);
      const play = await start(who, 'spot-the-difference');
      const photo = diffPhoto(play.photo.id)!;
      expect(play.photo.media).toHaveLength(2);
      for (const m of play.photo.media as Json[])
        expect(m).toMatchObject({
          status: 'READY',
          url: expect.any(String),
          attribution: expect.stringMatching(/edited$/),
        });
      expect(JSON.stringify(play)).not.toContain('spots');

      expect(await move(who, play.playId, { ready: true })).toMatchObject({
        status: 'ready',
      });
      const [first, ...rest] = photo.spots;
      expect(await move(who, play.playId, at(first))).toMatchObject({
        status: 'right',
        left: 4,
        done: false,
        spot: { spot: 0 },
      });
      expect(await move(who, play.playId, at(first))).toEqual({
        status: 'taken',
      });
      const nowhere = [0.02, 0.98]
        .flatMap((x) => [0.03, 0.97].map((y) => ({ x, y })))
        .find((p) =>
          photo.spots.every(
            (s) =>
              Math.hypot(
                p.x - s.x,
                ((p.y - s.y) * photo.height) / photo.width,
              ) >
              Math.max(s.r, 0.06) + 0.02,
          ),
        )!;
      expect(await move(who, play.playId, nowhere)).toMatchObject({
        status: 'wrong',
      });
      expect(await move(who, play.playId, at(rest[0]))).toMatchObject({
        status: 'frozen',
      });
      await edit(play.playId, (p) => (p.frozenUntil = 0));
      for (const [i, s] of rest.entries())
        expect(await move(who, play.playId, at(s))).toMatchObject({
          status: 'right',
          done: i === rest.length - 1,
        });
      const done = await finish(who, play.playId);
      expect(done.body).toMatchObject({
        correct: 5,
        total: 5,
        misses: 1,
        record: true,
        spots: photo.spots,
      });
      expect(done.body.score).toBeGreaterThan(500);
      // A photo met is not dealt again while there are new ones.
      const next = await start(who, 'spot-the-difference');
      expect(next.photo.id).not.toBe(photo.id);
      expect(next.photo.level).toBe(1);
    });

    it('a tap after the time is late, and giving up shows what was left', async () => {
      const play = await start(player, 'spot-the-difference');
      const photo = diffPhoto(play.photo.id)!;
      await move(player, play.playId, { ready: true });
      await move(player, play.playId, at(photo.spots[0]));
      await edit(play.playId, (p) => (p.startedAt -= 100_000));
      expect(await move(player, play.playId, at(photo.spots[1]))).toEqual({
        status: 'late',
        found: 1,
      });
      const done = await finish(player, play.playId);
      expect(done.body).toMatchObject({
        score: 100,
        correct: 1,
        found: [0],
        spots: photo.spots,
      });
      expectCode(
        await client(t, player).post(`/boards/plays/${play.playId}/move`, {
          x: 0.5,
          y: 0.5,
        }),
        409,
        'BOARD_PLAY_OVER',
      );
    });

    it('a player who has met them all gets the one met longest ago', async () => {
      const who = await signUp(t);
      const ids = diffPhotos().map((p) => p.id);
      await t.prisma.boardSeen.createMany({
        data: ids.map((itemId, i) => ({
          userId: who.id,
          game: 'spot-the-difference',
          itemId,
          at: new Date(Date.now() - (i === 3 ? 9 : 1) * 86_400_000),
        })),
      });
      expect((await start(who, 'spot-the-difference')).photo.id).toBe(ids[3]);
    });
  });

  describe('Memory', () => {
    const pairOf = (face: Json) =>
      memoryPairs().find((p) =>
        face.kind === 'picture' ? p.art === face.art : p.clue === face.text,
      )!.id;

    it('keeps the cards to itself until each is turned over', async () => {
      const who = await signUp(t);
      const play = await start(who, 'memory-pairs');
      expect(play.cards).toHaveLength(16);
      expect((play.cards as Json[]).every((c) => c.face === null)).toBe(true);
      expectCode(await finish(who, play.playId), 409, 'BOARD_PLAY_OVER');

      // Turn every card over once, two at a time, then play the pairs known.
      const known = new Map<string, number[]>();
      const taken = new Set<string>();
      let last: Json = {};
      const open = async (card: number) => {
        last = await move(who, play.playId, { card });
        expect(last.status).toBe('open');
        const pair = pairOf(last.face);
        const at = known.get(pair) ?? [];
        if (!at.includes(card)) known.set(pair, [...at, card]);
        if (last.pair) taken.add(pair);
      };
      for (let c = 0; c < 16; c += 2) {
        await open(c);
        expect(last.pair).toBeNull();
        expect(await move(who, play.playId, { card: c })).toEqual({
          status: 'not_allowed',
        });
        await open(c + 1);
        expect(typeof last.pair).toBe('boolean');
      }
      for (const [pair, [a, b]] of known)
        if (!taken.has(pair)) {
          await open(a);
          await open(b);
          expect(last.pair).toBe(true);
        }
      expect(last.done).toBe(true);
      const done = await finish(who, play.playId);
      expect(done.body).toMatchObject({ correct: 8, total: 8, record: true });
      expect(done.body.turns).toBeGreaterThanOrEqual(8);
      expect(done.body.xp).toBeGreaterThan(5);
    });
  });

  describe('Draw and guess', () => {
    /** The doodle on screen, from its lines: nothing else on the wire names it. */
    const shownAs = (view: Json): Doodle =>
      doodles().find(
        (d) => JSON.stringify(d.lines) === JSON.stringify(view.lines),
      )!;

    it('sends ten doodles with no name on them, and judges each name', async () => {
      const play = await start(player, 'draw-and-guess');
      expect(play).toMatchObject({
        itemMs: 25000,
        total: DOODLES_A_GAME,
        side: 255,
        credit: expect.stringContaining('CC BY 4.0'),
      });
      const dealt = (play.doodles as Json[]).map(shownAs);
      expect(new Set(dealt.map((d) => d.word)).size).toBe(DOODLES_A_GAME);
      const first = drawWord(dealt[0].word)!;
      expect(JSON.stringify(play)).not.toContain(first.ar);

      const go = (body: object) => move(player, play.playId, body);
      const rush = (ms: number) => edit(play.playId, (p) => (p.since -= ms));
      expect(await go({ item: 1, text: first.ar })).toEqual({ status: 'late' });
      expect(await go({ item: 0, text: 'كلام ملوش علاقة' })).toEqual({
        status: 'wrong',
      });
      await rush(3000);
      const right = await go({ item: 0, text: first.en, ms: 2500 });
      expect(right).toMatchObject({
        status: 'right',
        word: { ar: first.ar, en: first.en },
        done: false,
      });
      expect(right.points).toBeGreaterThan(80);
      // Sent twice, it is answered the same and paid once.
      expect(await go({ item: 0, text: first.en, ms: 2500 })).toEqual(right);
      // A time that could not be is not believed.
      await rush(20_000);
      const slow = await go({
        item: 1,
        text: drawWord(dealt[1].word)!.ar,
        ms: 20_000,
      });
      expect(slow.points).toBeLessThan(right.points);
      const passed = await go({ item: 2, pass: true });
      expect(passed).toMatchObject({
        status: 'passed',
        points: 0,
        word: { ar: drawWord(dealt[2].word)!.ar },
      });
      // Its time ran out long ago: the name is right, and too late.
      await rush(60_000);
      expect(
        await go({ item: 3, text: drawWord(dealt[3].word)!.ar, ms: 60_000 }),
      ).toMatchObject({ status: 'passed', points: 0 });
      for (let i = 4; i < DOODLES_A_GAME; i++) {
        await rush(2000);
        expect(
          await go({ item: i, text: drawWord(dealt[i].word)!.ar, ms: 1500 }),
        ).toMatchObject({ status: 'right', done: i === DOODLES_A_GAME - 1 });
      }
      const end = await finish(player, play.playId);
      expect(end.status).toBe(200);
      expect(end.body).toMatchObject({
        correct: DOODLES_A_GAME - 2,
        total: DOODLES_A_GAME,
      });
      expect((end.body as Json).score).toBeGreaterThan(400);
      expect(await best(player)).toHaveProperty(['draw-and-guess']);
    });

    it('deals doodles this player has not met', async () => {
      const again = await start(player, 'draw-and-guess');
      const seen = await t.prisma.boardSeen.findMany({
        where: { userId: player.user.id, game: 'draw-and-guess' },
        select: { itemId: true },
      });
      expect(seen).toHaveLength(DOODLES_A_GAME * 2);
      expect(new Set(seen.map((s) => s.itemId)).size).toBe(DOODLES_A_GAME * 2);
      expect(again.doodles).toHaveLength(DOODLES_A_GAME);
    });

    it('a move with nothing in it is refused', async () => {
      const play = await start(player, 'draw-and-guess');
      for (const body of [{ text: 'قطة' }, { item: 0 }, { item: 0, text: ' ' }])
        expect(
          (
            await client(t, player).post(
              `/boards/plays/${play.playId}/move`,
              body,
            )
          ).status,
        ).toBe(400);
    });
  });

  it('a day of playing stops paying XP, and still keeps the score', async () => {
    const who = await signUp(t);
    await t.prisma.boardPlay.createMany({
      data: Array.from({ length: 12 }, (_, i) => ({
        id: `${who.id}-${i}`,
        userId: who.id,
        game: 'quick-eye',
        score: 1,
        correct: 1,
        total: 1,
        ms: 60_000,
        xpAwarded: 6,
      })),
    });
    const play = await start(who, 'quick-eye');
    const taps = [0, 1].map((i) => ({
      symbol: shared(play.deals[i]),
      at: 500 + i * 600,
    }));
    const done = await finish(who, play.playId, { taps });
    expect(done.body).toMatchObject({ score: 2, xp: 0, record: true });
  });
});
