import type { Prisma } from '@prisma/client';
import * as differences from '../../src/boards/differences';
import { memoryPairs } from '../../src/boards/memory';
import { createTestApp, TestApp } from '../kit/app';
import { Actor, asAdmin, client, setFlags, signUp } from '../kit/actors';
import {
  closeAll,
  fastPhases,
  OpenRoom,
  openRoom,
  quiesce,
  sleep,
} from '../kit/live';
import { connect, GameClient } from '../kit/socket';

/** Socket-only suite: the REST routes it touches are declared by rooms/boards files. */
export const COVERS: string[] = [];

type Json = Record<string, any>;

describe('games with no quiz in a room (e2e)', () => {
  let t: TestApp;
  let admin: Actor;
  let restorePhases: () => void;
  const readyBefore = differences.DIFF_READY_MS;
  const rules = new Map<string, Prisma.JsonObject>();
  const open: GameClient[] = [];

  /** A game's times for the matches started next; rules are frozen at start. */
  async function setTimes(slug: string, board: Json) {
    const seeded = rules.get(slug)!;
    await t.prisma.mode.update({
      where: { slug },
      data: {
        rules: { ...seeded, board: { ...(seeded.board as object), ...board } },
      },
    });
  }

  async function room(size = 2, settings: Json = {}) {
    const actors = await Promise.all(
      Array.from({ length: size }, () => signUp(t)),
    );
    const r = await openRoom(t, actors[0], actors.slice(1), { settings });
    open.push(...r.clients);
    return { r, actors, clients: r.clients };
  }

  const begin = async (r: OpenRoom, modeId: string, opts: Json = {}) => {
    const ack = await r.clients[0].emit('room:start', {
      roomId: r.roomId,
      modeId,
      ...opts,
    });
    expect(ack).toMatchObject({ ok: true });
    return ack.matchId as string;
  };

  const phase = (
    c: GameClient,
    matchId: string,
    name: string,
    round?: number,
  ) =>
    c.waitFor(
      'match:phase',
      (p) =>
        p.matchId === matchId &&
        p.phase === name &&
        (round === undefined || p.board?.round === round),
    );
  const podium = (c: GameClient, matchId: string) =>
    c.waitFor('match:podium', (p) => p.matchId === matchId);
  const shared = ([a, b]: string[][]) => a.find((s) => b.includes(s))!;

  beforeAll(async () => {
    t = await createTestApp();
    restorePhases = fastPhases();
    (differences as { DIFF_READY_MS: number }).DIFF_READY_MS = 200;
    admin = await asAdmin(t);
    for (const m of await t.prisma.mode.findMany({
      where: {
        slug: {
          in: [
            'quick-eye',
            'spot-the-difference',
            'memory-pairs',
            'draw-and-guess',
          ],
        },
      },
    }))
      rules.set(m.slug!, m.rules as Prisma.JsonObject);
    await setTimes('quick-eye', { playSeconds: 5, resultSeconds: 0.3 });
    await setTimes('spot-the-difference', {
      playSeconds: 6,
      resultSeconds: 0.3,
    });
    await setTimes('memory-pairs', { playSeconds: 3, resultSeconds: 0.2 });
    await setTimes('draw-and-guess', { playSeconds: 8, resultSeconds: 0.4 });
  });
  afterAll(async () => {
    closeAll(...open);
    for (const [slug, seeded] of rules)
      await t.prisma.mode.update({ where: { slug }, data: { rules: seeded } });
    (differences as { DIFF_READY_MS: number }).DIFF_READY_MS = readyBefore;
    await quiesce(t);
    restorePhases();
    await t.close();
  });

  it('needs two players, its switch, and a length it knows', async () => {
    const { r, clients } = await room(1);
    const go = (body: Json = {}) =>
      clients[0].emit('room:start', {
        roomId: r.roomId,
        modeId: 'quick-eye',
        ...body,
      });
    expect(await go()).toMatchObject({
      ok: false,
      error: { code: 'BOARD_PLAYERS' },
    });
    expect(await go({ length: 'HUGE' })).toMatchObject({
      ok: false,
      error: { code: 'BAD_REQUEST' },
    });
    const restore = await setFlags(t, admin, { game_quick_eye: false });
    try {
      expect(await go()).toMatchObject({
        ok: false,
        error: { code: 'BOARD_OFF' },
      });
    } finally {
      await restore();
    }
  });

  it('Quick Eye: the first right tap takes the point, a wrong one waits, five win', async () => {
    const { r, actors, clients } = await room(3, { nextBoardLength: 'SHORT' });
    const [a, b, c] = clients;
    const matchId = await begin(r, 'quick-eye');
    const started = await c.waitFor('match:started');
    expect(started).toMatchObject({
      quiz: null,
      mode: { slug: 'quick-eye' },
      rules: { board: { game: 'quick-eye', target: 5 } },
    });

    for (let round = 0; round < 5; round++) {
      const p = await phase(a, matchId, 'BOARD_PLAY', round);
      expect(JSON.stringify(p.board)).not.toContain('"shared"');
      const right = shared(p.board.cards);
      const wrong = (p.board.cards[0] as string[]).find((s) => s !== right)!;
      const tap = (who: GameClient, symbol: string) =>
        who.emit('match:board_move', { matchId, round, symbol });
      if (round === 0) {
        expect(await tap(b, wrong)).toMatchObject({
          status: 'wrong',
          freezeMs: 2000,
        });
        expect(await tap(b, right)).toMatchObject({ status: 'frozen' });
        expect(
          await c.waitFor('match:board_move', (m) => m.kind === 'miss'),
        ).toMatchObject({ userId: actors[1].id, round: 0 });
      }
      const acks = await Promise.all([tap(a, right), tap(c, right)]);
      expect(acks.map((x) => x.status).sort()).toEqual(['late', 'right']);
      const shown = await phase(b, matchId, 'BOARD_RESULT', round);
      const winner = acks[0].status === 'right' ? actors[0].id : actors[2].id;
      expect(shown.board).toMatchObject({ shared: right, winner });
      if (Object.values(shown.board.scores as Json).includes(5)) break;
      if (round === 4) {
        // Nobody has five yet: the host takes the rest.
        for (let more = 5; ; more++) {
          const q = await phase(a, matchId, 'BOARD_PLAY', more);
          await a.emit('match:board_move', {
            matchId,
            round: more,
            symbol: shared(q.board.cards),
          });
          const s = await phase(a, matchId, 'BOARD_RESULT', more);
          if (Object.values(s.board.scores as Json).includes(5)) break;
        }
      }
    }
    const end = await podium(c, matchId);
    expect(end.standings[0]).toMatchObject({ score: 5, rank: 1 });
    // Players with the same score share the place.
    const loser = (end.standings as Json[]).find(
      (x) => x.userId === actors[1].id,
    )!;
    expect(loser.score).toBe(0);
    expect(loser.rank).toBe(
      1 + (end.standings as Json[]).filter((x) => x.score > 0).length,
    );
    expect(end.xp[end.standings[0].userId]).toBe(40);
    const rows = await t.prisma.matchPlayer.findMany({ where: { matchId } });
    expect(rows.find((x) => x.userId === actors[1].id)).toMatchObject({
      finalRank: loser.rank,
      finalScore: 0,
      xpAwarded: 5,
    });
    expect(
      await t.prisma.match.findUniqueOrThrow({ where: { id: matchId } }),
    ).toMatchObject({ status: 'FINISHED', quizId: null });
  });

  it('a deal nobody finds shows its answer and goes on; a room that left is given up', async () => {
    await setTimes('quick-eye', { playSeconds: 0.5, resultSeconds: 0.2 });
    const { r, clients } = await room(2);
    const matchId = await begin(r, 'quick-eye');
    const shown = await phase(clients[0], matchId, 'BOARD_RESULT', 0);
    expect(shown.board).toMatchObject({
      winner: null,
      shared: expect.any(String),
    });
    await phase(clients[0], matchId, 'ABORTED');
    await setTimes('quick-eye', { playSeconds: 5, resultSeconds: 0.3 });
    const after = await client(t, {}).get('/games');
    expect(after.status).toBe(200);
  });

  it('Spot the difference: each change belongs to its finder, and two photos end it', async () => {
    const { r, actors, clients } = await room(2);
    const [a, b] = clients;
    const matchId = await begin(r, 'spot-the-difference', { length: 'SHORT' });
    const seen: string[] = [];
    for (let round = 0; round < 2; round++) {
      const p = await phase(a, matchId, 'BOARD_PLAY', round);
      expect(p.board).toMatchObject({ total: 5, photos: 2, found: [] });
      expect(JSON.stringify(p)).not.toContain('spots');
      const photo = differences.diffPhoto(p.board.photo.id)!;
      seen.push(photo.id);
      const tap = (who: GameClient, s: { x: number; y: number }) =>
        who.emit('match:board_move', { matchId, round, x: s.x, y: s.y });
      expect(await tap(a, photo.spots[0])).toMatchObject({
        status: 'not_allowed',
      });
      await sleep(250);
      const first = await Promise.all([
        tap(a, photo.spots[0]),
        tap(b, photo.spots[0]),
      ]);
      expect(first.map((x) => x.status).sort()).toEqual(['right', 'taken']);
      // A phone has five moves a second.
      await sleep(600);
      for (const s of photo.spots.slice(1, 4))
        expect(await tap(a, s)).toMatchObject({ status: 'right' });
      // What is found is in the snapshot of somebody who comes back.
      if (round === 0) {
        const back = await connect(t, actors[1].accessToken);
        open.push(back);
        const joined = await back.emit('room:join', { roomId: r.roomId });
        expect(joined.ok).toBe(true);
        const snap = (joined.match ?? joined.snapshot) as Json;
        expect(snap).toMatchObject({ phase: 'BOARD_PLAY', quizId: null });
        expect(snap.board.found).toHaveLength(4);
        expect(JSON.stringify(snap.board)).not.toContain('"spots"');
      }
      expect(await tap(b, photo.spots[4])).toMatchObject({ status: 'right' });
      const shown = await phase(b, matchId, 'BOARD_RESULT', round);
      expect(shown.board.spots).toEqual(photo.spots);
      expect(shown.board.found).toHaveLength(5);
    }
    expect(new Set(seen).size).toBe(2);
    const end = await podium(b, matchId);
    const total = (end.standings as Json[]).reduce((n, s) => n + s.score, 0);
    expect(total).toBe(10);
    expect(end.standings[0].userId).toBe(actors[0].id);
    // The photos are not new to either of them any more.
    expect(
      await t.prisma.boardSeen.count({
        where: { userId: { in: actors.map((x) => x.id) } },
      }),
    ).toBe(4);
  });

  it('Memory: one player at a time, a pair plays again, and the closed cards stay secret', async () => {
    const pairOf = (face: Json) =>
      memoryPairs().find((p) =>
        face.kind === 'picture' ? p.art === face.art : p.clue === face.text,
      )!.id;
    const { r, actors, clients } = await room(2);
    const by = new Map(actors.map((x, i) => [x.id, clients[i]]));
    const matchId = await begin(r, 'memory-pairs', { length: 'SHORT' });
    const faces = new Map<number, string>();
    const taken = new Set<number>();
    const learn = (card: number, face: Json) => faces.set(card, pairOf(face));
    let before: { turn: string; pair: boolean } | null = null;
    for (let round = 0; ; round++) {
      const p = await phase(clients[0], matchId, 'BOARD_PLAY', round);
      expect(p.board.cards).toHaveLength(12);
      expect((p.board.cards as Json[]).filter((c) => c.face).length).toBe(
        taken.size,
      );
      const turn = p.board.turn as string;
      if (before) expect(turn === before.turn).toBe(before.pair);
      const me = by.get(turn)!;
      const other = [...by].find(([id]) => id !== turn)![1];
      const flip = (who: GameClient, card: number) =>
        who.emit('match:board_move', { matchId, round, card });
      expect(await flip(other, 0)).toMatchObject({ status: 'not_your_turn' });
      const closed = [...Array(12).keys()].filter((i) => !taken.has(i));
      // A pair already seen, else the next card nobody has turned over.
      const known = closed.find((i) =>
        closed.some(
          (j) => j !== i && faces.has(i) && faces.get(i) === faces.get(j),
        ),
      );
      const first = known ?? closed.find((i) => !faces.has(i))!;
      expect(await flip(me, first)).toMatchObject({
        status: 'open',
        pair: null,
      });
      const shownFirst = await other.waitFor(
        'match:board_move',
        (m) => m.round === round && m.card === first,
      );
      learn(first, shownFirst.face);
      const second =
        closed.find((i) => i !== first && faces.get(i) === faces.get(first)) ??
        closed.find((i) => i !== first && !faces.has(i))!;
      const ack = await flip(me, second);
      expect(ack.status).toBe('open');
      const shown = await phase(clients[1], matchId, 'BOARD_RESULT', round);
      learn(second, shown.board.cards[second].face);
      expect(shown.board.pair).toBe(ack.pair);
      if (ack.pair) [first, second].forEach((i) => taken.add(i));
      before = { turn, pair: ack.pair };
      if (taken.size === 12) break;
    }
    const end = await podium(clients[1], matchId);
    expect((end.standings as Json[]).reduce((n, s) => n + s.score, 0)).toBe(6);
  });

  it('a turn nobody plays passes to the next player', async () => {
    await setTimes('memory-pairs', { playSeconds: 0.5, resultSeconds: 0.2 });
    const { r, clients } = await room(2);
    const matchId = await begin(r, 'memory-pairs');
    const one = await phase(clients[0], matchId, 'BOARD_PLAY', 0);
    const two = await phase(clients[0], matchId, 'BOARD_PLAY', 1);
    expect(two.board.turn).not.toBe(one.board.turn);
    await setTimes('memory-pairs', { playSeconds: 3, resultSeconds: 0.2 });
    await clients[0].emit('match:end', { matchId });
  });

  describe('Draw and guess', () => {
    const line = (id: number, p: number[], c = 1, w = 1) => ({ id, c, w, p });
    /** Who draws this turn, with its word, and those who guess. */
    async function turn(
      actors: Actor[],
      clients: GameClient[],
      matchId: string,
      round: number,
    ) {
      const p = await phase(clients[0], matchId, 'BOARD_PLAY', round);
      const i = actors.findIndex((a) => a.user.id === p.board.drawer);
      expect(i).toBeGreaterThanOrEqual(0);
      const secret = await clients[i].waitFor(
        'match:draw_word',
        (d) => d.matchId === matchId && d.round === round,
      );
      return {
        board: p.board as Json,
        drawer: clients[i],
        artist: actors[i],
        word: secret.word as string,
        secret,
        guessers: clients.filter((_, n) => n !== i),
        players: actors.filter((_, n) => n !== i),
      };
    }
    const guess = (
      c: GameClient,
      matchId: string,
      round: number,
      text: string,
    ) => c.emit('match:board_move', { matchId, round, text });

    it('the word is told to its player only, the lines to everyone, and the first guess is worth most', async () => {
      const { r, actors, clients } = await room(3, {
        nextBoardLength: 'SHORT',
      });
      const matchId = await begin(r, 'draw-and-guess');
      const one = await turn(actors, clients, matchId, 0);
      // Four drawings at least, and everyone draws as often: six for three players.
      expect(one.board).toMatchObject({ game: 'draw-and-guess', turns: 6 });
      expect(one.secret).toMatchObject({ canChange: true });
      expect(one.board).not.toHaveProperty('word');
      expect(
        (one.board.letters as number[]).reduce((n, x) => n + x, 0),
      ).toBeGreaterThan(1);
      const [b, c] = one.guessers;
      for (const g of [b, c])
        expect(g.events.filter((e) => e.event === 'match:draw_word')).toEqual(
          [],
        );

      const draw = (who: GameClient, op: Json) =>
        who.emit('match:draw', { matchId, round: 0, ...op });
      expect(await draw(b, { lines: [line(1, [1, 1])] })).toMatchObject({
        ok: true,
        status: 'not_your_turn',
      });
      expect(await draw(one.drawer, { lines: 'x' })).toMatchObject({
        ok: false,
        error: { code: 'BAD_REQUEST' },
      });
      expect(
        await draw(one.drawer, { lines: [line(1, [10, 10, 20, 20])] }),
      ).toMatchObject({ ok: true, status: 'ok' });
      expect(await c.waitFor('match:drawn')).toMatchObject({
        round: 0,
        lines: [line(1, [10, 10, 20, 20])],
      });
      // The same line goes on, a second one is taken back.
      await draw(one.drawer, { lines: [line(1, [30, 30])] });
      await draw(one.drawer, { lines: [line(2, [500, 500, 600, 600], 3, 2)] });
      await draw(one.drawer, { undo: true });
      // It cannot be another word once something is drawn.
      expect(
        await one.drawer.emit('match:draw_turn', {
          matchId,
          round: 0,
          action: 'change',
        }),
      ).toMatchObject({ ok: true, status: 'not_allowed' });

      // A wrong guess is on everyone's screen; the player who draws may not guess.
      expect(await guess(b, matchId, 0, 'حاجة تانية خالص')).toMatchObject({
        status: 'wrong',
      });
      expect(
        await c.waitFor('match:board_move', (m) => m.kind === 'guess'),
      ).toMatchObject({
        text: 'حاجة تانية خالص',
        userId: one.players[0].user.id,
      });
      expect(await guess(one.drawer, matchId, 0, one.word)).toMatchObject({
        status: 'not_allowed',
      });

      expect(await guess(b, matchId, 0, one.word)).toMatchObject({
        status: 'right',
      });
      const first = await c.waitFor(
        'match:board_move',
        (m) => m.kind === 'guessed',
      );
      expect(first).toMatchObject({ points: 3 });
      expect(JSON.stringify(first)).not.toContain(one.word);
      expect(first.scores).toEqual({
        [one.players[0].user.id]: 3,
        [one.artist.user.id]: 1,
      });
      expect(
        await b.waitFor('match:draw_word', (d) => d.round === 0),
      ).toMatchObject({ word: one.word, canChange: false });
      expect(c.events.filter((e) => e.event === 'match:draw_word')).toEqual([]);

      // Whoever joins again finds the drawing as it is, and no word.
      const joined = await c.emit('room:join', { roomId: r.roomId });
      expect(joined.ok).toBe(true);
      const again = (joined.match ?? joined.snapshot) as Json;
      expect(again.board).toMatchObject({
        round: 0,
        drawer: one.artist.user.id,
        guessed: { [one.players[0].user.id]: 3 },
        lines: [line(1, [10, 10, 20, 20, 30, 30])],
      });
      expect(again.board).not.toHaveProperty('word');

      // The last one to guess ends the turn, and the word is shown to all.
      expect(await guess(c, matchId, 0, one.word)).toMatchObject({
        status: 'right',
      });
      const end = await phase(c, matchId, 'BOARD_RESULT', 0);
      expect(end.board).toMatchObject({
        word: one.word,
        guessed: {
          [one.players[0].user.id]: 3,
          [one.players[1].user.id]: 2,
        },
        scores: { [one.artist.user.id]: 2 },
      });

      // Another player draws next, another word on a clean sheet.
      const two = await turn(actors, clients, matchId, 1);
      expect(two.artist.user.id).not.toBe(one.artist.user.id);
      expect(two.word).not.toBe(one.word);

      // The drawing of the turn before can still be reported, against its player only.
      const report = (who: Actor, body: Json) =>
        client(t, who).post('/reports', {
          targetType: 'USER',
          targetId: one.artist.user.id,
          reason: 'offensive',
          drawing: { matchId, round: 0 },
          ...body,
        });
      const sent = await report(one.players[1], {});
      expect(sent.status).toBe(201);
      const row = await t.prisma.report.findUniqueOrThrow({
        where: { id: (sent.body as Json).id },
      });
      expect(row.evidence).toMatchObject({
        kind: 'drawing',
        matchId,
        round: 0,
        word: { ar: expect.any(String), en: expect.any(String) },
      });
      expect((row.evidence as Json).svg).toMatch(/^<svg /);
      expect(row.details).toContain((row.evidence as Json).word.ar);
      expect((await report(one.players[1], {})).body).toEqual({
        id: row.id,
        duplicate: true,
      });
      expect(
        (await report(one.players[1], { targetId: one.players[0].user.id }))
          .status,
      ).toBe(404);
      expect((await report(await signUp(t), {})).status).toBe(404);
      await clients[0].emit('match:end', { matchId });
    });

    it('another word once, a turn skipped by its player or the host, and a podium with the scores', async () => {
      const { r, actors, clients } = await room(2, {
        nextBoardLength: 'SHORT',
      });
      const matchId = await begin(r, 'draw-and-guess');
      const act = (who: GameClient, round: number, action: string) =>
        who.emit('match:draw_turn', { matchId, round, action });
      const one = await turn(actors, clients, matchId, 0);
      const [g] = one.guessers;
      expect(await act(g, 0, 'change')).toMatchObject({
        status: 'not_your_turn',
      });
      expect(await act(one.drawer, 0, 'dance')).toMatchObject({ ok: false });
      expect(await act(one.drawer, 0, 'change')).toMatchObject({
        status: 'ok',
      });
      const second = await one.drawer.waitFor(
        'match:draw_word',
        (d) => d.canChange === false,
      );
      expect(second.word).not.toBe(one.word);
      const told = await g.waitFor(
        'match:board_move',
        (m) => m.kind === 'changed',
      );
      expect(told.letters).toEqual(expect.any(Array));
      expect(told).not.toHaveProperty('word');
      expect(await act(one.drawer, 0, 'change')).toMatchObject({
        status: 'not_allowed',
      });
      // The word it was before is only a wrong guess now.
      expect(await guess(g, matchId, 0, one.word)).toMatchObject({
        status: expect.stringMatching(/wrong|close/),
      });
      // Nobody guesses it: its player gives up, and nobody scores.
      expect(await act(one.drawer, 0, 'skip')).toMatchObject({ status: 'ok' });
      const over = await phase(g, matchId, 'BOARD_RESULT', 0);
      expect(over.board).toMatchObject({ word: second.word, guessed: {} });

      const two = await turn(actors, clients, matchId, 1);
      await guess(two.guessers[0], matchId, 1, two.word);
      await phase(clients[0], matchId, 'BOARD_RESULT', 1);
      const host = clients[0];
      const three = await turn(actors, clients, matchId, 2);
      expect(await act(host, 2, 'skip')).toMatchObject({ status: 'ok' });
      expect(await act(three.drawer, 2, 'skip')).toMatchObject({
        status: 'late',
      });
      const four = await turn(actors, clients, matchId, 3);
      await guess(four.guessers[0], matchId, 3, four.word);
      const won = await podium(host, matchId);
      const scores = (won.standings as Json[]).map((x) => x.score as number);
      // Two words were guessed: three points for the guess, one for the drawing.
      expect(scores.reduce((n, x) => n + x, 0)).toBe(8);
      const met = await t.prisma.boardSeen.count({
        where: { userId: actors[0].user.id, game: 'draw-and-guess' },
      });
      expect(met).toBe(8);
    });

    it('a text the room should not see is refused, and only its player is told', async () => {
      const { r, actors, clients } = await room(3);
      const matchId = await begin(r, 'draw-and-guess');
      const one = await turn(actors, clients, matchId, 0);
      const [b] = one.guessers;
      expect(await guess(b, matchId, 0, 'س'.repeat(41))).toMatchObject({
        status: 'refused',
      });
      expect(await guess(b, matchId, 0, 'رحلة إلى إسرائيل')).toMatchObject({
        status: 'refused',
      });
      expect(await guess(b, matchId, 0, '   ')).toMatchObject({ ok: false });
      expect(
        one.drawer.events.filter(
          (e) => e.event === 'match:board_move' && e.payload?.kind === 'guess',
        ),
      ).toEqual([]);
      await clients[0].emit('match:end', { matchId });
    });

    it('goes on with another player when the one who draws has left for good', async () => {
      const { r, actors, clients } = await room(3);
      const matchId = await begin(r, 'draw-and-guess');
      const one = await turn(actors, clients, matchId, 0);
      one.drawer.close();
      const left = one.guessers[0];
      await phase(left, matchId, 'BOARD_RESULT', 0);
      const next = await phase(left, matchId, 'BOARD_PLAY', 1);
      expect(next.board.drawer).not.toBe(one.artist.user.id);
      await Promise.all(
        one.guessers.map((c) => c.emit('match:end', { matchId })),
      );
    });
  });

  it('stops while everyone is away, and deals the same board again when one is back', async () => {
    const { r, actors, clients } = await room(2);
    const matchId = await begin(r, 'memory-pairs');
    const p = await phase(clients[0], matchId, 'BOARD_PLAY', 0);
    closeAll(...clients);
    await sleep(400);
    const back = await connect(t, actors[0].accessToken);
    open.push(back);
    await back.emit('room:join', { roomId: r.roomId });
    const again = await phase(back, matchId, 'BOARD_PLAY', 0);
    expect(again.phaseSeq).toBeGreaterThan(p.phaseSeq);
    expect(again.board.turn).toBe(actors[0].id);
    await back.emit('match:end', { matchId });
  });
});
