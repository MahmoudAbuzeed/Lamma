import { createTestApp, TestApp } from '../kit/app';
import { Actor, asAdmin, client, guest, setFlags, signUp } from '../kit/actors';
import { expectCode, seedGamePacks } from '../kit/content';
import {
  closeAll,
  correctPayload,
  eventsOf,
  fastPhases,
  openRoom,
  playMatch,
  quiesce,
} from '../kit/live';
import type { QuizDocument } from '../../src/quiz/quiz-document';
import { GAMES } from '../../src/games/games';

export const COVERS = ['GET /games'];

type Json = Record<string, any>;

describe('games shelf (e2e)', () => {
  let t: TestApp;
  let restorePhases: () => void;
  let admin: Actor;
  let player: Actor;
  const shelf = async (who: { accessToken?: string } = {}) => {
    const res = await client(t, who).get('/games');
    expect(res.status).toBe(200);
    return res.body.games as Json[];
  };
  const gameOn = async (key: string) =>
    (await shelf()).find((g) => g.key === key)!;
  const docOf = async (quizId: string) =>
    (
      await t.prisma.quizVersion.findFirstOrThrow({
        where: { quizId, publishedAt: { not: null } },
        orderBy: { version: 'desc' },
      })
    ).doc as unknown as QuizDocument;

  beforeAll(async () => {
    t = await createTestApp();
    restorePhases = fastPhases();
    await seedGamePacks(t.prisma);
    [admin, player] = await Promise.all([asAdmin(t), signUp(t)]);
  });
  afterAll(async () => {
    await quiesce(t);
    restorePhases();
    await t.close();
  });

  it('lists every seeded game in order, to anyone', async () => {
    const games = await shelf();
    expect(games.map((g) => g.key)).toEqual(GAMES.map((g) => g.key));
    for (const g of games)
      expect(g).toEqual({
        key: expect.any(String),
        mode: { id: expect.any(String), slug: expect.any(String) },
        quizId: expect.any(String),
        roundSize: 10,
        solo: true,
        room: true,
        // Extra sets have a switch of their own.
        sets: [],
      });
    expect(await shelf(await guest(t))).toEqual(games);
  });

  it('keeps a game off every list of quizzes and modes', async () => {
    const games = await shelf();
    const ids = games.map((g) => g.quizId);
    const lists = await Promise.all([
      client(t, player).get('/quizzes?limit=50&sort=new'),
      client(t, player).get('/quizzes?limit=50&bank=true'),
      client(t, player).get('/quizzes?limit=50&format=MAP'),
    ]);
    for (const res of lists) {
      expect(res.status).toBe(200);
      expect(
        (res.body.items as Json[]).filter((q) => ids.includes(q.id)),
      ).toEqual([]);
    }
    const modes = await client(t, player).get('/modes');
    const slugs = (modes.body as Json[]).map((m) => m.slug);
    for (const g of games) expect(slugs).not.toContain(g.mode.slug);
  });

  it('closes the card, the pack and its plays when a game is switched off', async () => {
    const { quizId } = await gameOn('where-is-it');
    const restore = await setFlags(t, admin, { game_where_is_it: false });
    try {
      expect((await shelf()).map((g) => g.key)).not.toContain('where-is-it');
      expectCode(
        await client(t, player).get(`/quizzes/${quizId}`),
        404,
        'QUIZ_NOT_FOUND',
      );
    } finally {
      await restore();
    }
    expect(await gameOn('where-is-it')).toBeTruthy();
  });

  it('deals a solo round of photos and scores each pin by its distance', async () => {
    const game = await gameOn('where-is-it');
    const open = await client(t, player).get(`/quizzes/${game.quizId}`);
    expect(open.status).toBe(200);
    expect(open.body.modes.map((m: Json) => m.slug)).toEqual(['where-is-it']);
    expect(open.body.modes[0].name).toBe('فين ده؟');
    const items = open.body.doc.items as Json[];
    expect(items).toHaveLength(10);
    for (const i of items) {
      expect(i.prompt.kind).toBe('image');
      expect(i.input.correctPoint).toBeUndefined();
      expect(i.explanation).toBeUndefined();
    }
    expect(open.body.preload.length).toBeGreaterThanOrEqual(10);

    const doc = await docOf(game.quizId);
    const at = (id: string) =>
      doc.items.find((i) => i.id === id)!.input.correctPoint!;
    // The first pin is on the spot, each later one four degrees further north or south.
    const answers = items.map((i, n) => {
      const p = at(i.id);
      const lat = p.lat > 0 ? p.lat - 4 * n : p.lat + 4 * n;
      return { itemId: i.id, payload: { lat, lng: p.lng }, latencyMs: 9000 };
    });
    const res = await client(t, player).post(`/quizzes/${game.quizId}/plays`, {
      version: open.body.publishedVersion,
      modeId: game.mode.slug,
      durationMs: 90_000,
      answers,
    });
    expect(res.status).toBe(201);
    const per = new Map((res.body.perItem as Json[]).map((p) => [p.itemId, p]));
    const points = items.map((i) => {
      const level = { EASY: 1, MEDIUM: 1.25, HARD: 1.5 } as Json;
      return per.get(i.id)!.points / level[i.difficulty as string];
    });
    for (let n = 1; n < 7; n++) expect(points[n]).toBeLessThan(points[n - 1]);
    expect(per.get(items[9].id)).toMatchObject({ isCorrect: false, points: 0 });
    expect(per.get(items[0].id)!.reveal.point).toEqual(at(items[0].id));
    expect(per.get(items[0].id)!.explanation).toBe(
      doc.items.find((i) => i.id === items[0].id)!.explanation,
    );
    expect(res.body.bank.finished).toBe(false);

    const wrong = await client(t, player).post(
      `/quizzes/${game.quizId}/plays`,
      {
        version: open.body.publishedVersion,
        modeId: 'classic',
        durationMs: 1000,
        answers: [],
      },
    );
    expectCode(wrong, 400, 'MODE_NOT_APPLICABLE');
    const progress = await client(t, player).get('/me/bank-progress');
    expect((progress.body.items as Json[]).map((p) => p.quizId)).not.toContain(
      game.quizId,
    );
  });

  it('plays in a room, and the reveal shows where everyone put their pin', async () => {
    const game = await gameOn('where-is-it');
    const [host, rival] = await Promise.all([signUp(t), signUp(t)]);
    const room = await openRoom(t, host, [rival], { title: 'Where' });
    const [hc, rc] = room.clients;
    try {
      const started = await hc.emit('room:start', {
        roomId: room.roomId,
        quizId: game.quizId,
        modeId: game.mode.slug,
        itemCount: 3,
      });
      expect(started).toMatchObject({ ok: true });
      const matchId = started.matchId as string;
      const doc = await docOf(game.quizId);
      await Promise.all([
        playMatch(t, hc, matchId, { delayMs: 100 }),
        playMatch(t, rc, matchId, { delayMs: 100, answer: () => false }),
      ]);
      const reveals = eventsOf(rc, 'match:reveal', matchId);
      expect(reveals).toHaveLength(3);
      for (const r of reveals) {
        const pins = new Map(
          (r.perPlayer as Json[]).map((p) => [p.userId, p.payload]),
        );
        const item = doc.items.find((i) => i.id === r.itemId);
        if (item) expect(pins.get(host.id)).toEqual(correctPayload(doc, item));
        expect(pins.get(rival.id)).toEqual({
          lat: expect.any(Number),
          lng: expect.any(Number),
        });
      }
    } finally {
      closeAll(hc, rc);
    }
  }, 60_000);
});
