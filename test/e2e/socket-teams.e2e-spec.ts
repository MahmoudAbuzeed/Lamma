import { randomUUID } from 'crypto';
import { createTestApp, TestApp } from '../kit/app';
import { Actor, asAdmin, client, setFlags, signUp } from '../kit/actors';
import { connect, GameClient } from '../kit/socket';
import {
  correctPayload,
  eventsOf,
  fastPhases,
  FixtureQuiz,
  fixtureQuiz,
  OpenRoom,
  openRoom,
  quiesce,
  sleep,
  wrongPayload,
} from '../kit/live';
import type { Item } from '../../src/quiz/quiz-document';

/** Socket-only suite: the REST routes it touches are declared by rooms/modes/quizzes files. */
export const COVERS: string[] = [];

interface Seat {
  id: string;
  actor: Actor;
  client: GameClient;
}

interface Table {
  r: OpenRoom;
  roomId: string;
  seats: Seat[];
  host: Seat;
}

describe('socket teams (e2e)', () => {
  let t: TestApp;
  let admin: Actor;
  let restorePhases: () => void;
  let quiz: FixtureQuiz;
  const open: GameClient[] = [];

  async function table(size = 4): Promise<Table> {
    const actors = await Promise.all(
      Array.from({ length: size }, () => signUp(t)),
    );
    const r = await openRoom(t, actors[0], actors.slice(1), {
      settings: { maxPlayers: 8 },
    });
    open.push(...r.clients);
    const seats = actors.map((actor, i) => ({
      id: actor.id,
      actor,
      client: r.clients[i],
    }));
    return { r, roomId: r.roomId, seats, host: seats[0] };
  }

  /** The first two seats take side 0, the others side 1. */
  async function chooseSides(tb: Table) {
    for (const [i, s] of tb.seats.entries())
      expect(
        await s.client.emit('room:team', {
          roomId: tb.roomId,
          team: i < 2 ? 0 : 1,
        }),
      ).toMatchObject({ ok: true });
  }

  const start = (tb: Table, opts: Record<string, unknown> = {}) =>
    tb.host.client.emit('room:start', {
      roomId: tb.roomId,
      quizId: quiz.id,
      modeId: 'teams',
      itemCount: 3,
      itemSeconds: 5,
      ...opts,
    });

  /** The items of a match in the order it asks them. */
  async function itemsOf(matchId: string): Promise<Item[]> {
    const match = await t.prisma.match.findUniqueOrThrow({
      where: { id: matchId },
      select: { itemOrder: true },
    });
    return (match.itemOrder as string[]).map((id) =>
      quiz.doc.items.find((i) => i.id === id)!,
    );
  }

  const question = (c: GameClient, matchId: string, itemIdx: number) =>
    c.waitFor(
      'match:phase',
      (p) =>
        p.matchId === matchId &&
        p.phase === 'QUESTION' &&
        p.itemIdx === itemIdx,
    );

  const reveal = (c: GameClient, matchId: string, itemIdx: number) =>
    c.waitFor(
      'match:reveal',
      (p) => p.matchId === matchId && p.itemIdx === itemIdx,
    );

  beforeAll(async () => {
    t = await createTestApp();
    restorePhases = fastPhases();
    admin = await asAdmin(t);
    quiz = await fixtureQuiz(t, 'mcq-1');
  });

  afterAll(async () => {
    restorePhases();
    await quiesce(t, open);
    await t.close();
  });

  describe('while its switch is off', () => {
    it('is not listed, reads off in the public flags and cannot be started', async () => {
      const modes = await client(t).get('/modes');
      expect(modes.body.map((m: any) => m.slug)).not.toContain('teams');
      const flags = await client(t).get('/feature-flags');
      expect(flags.body.find((f: any) => f.key === 'team_play')).toMatchObject({
        enabled: false,
      });
      const tb = await table();
      await chooseSides(tb);
      expect(await start(tb)).toMatchObject({
        ok: false,
        error: { code: 'TEAMS_OFF' },
      });
    });
  });

  describe('with its switch on', () => {
    let restoreFlags: () => Promise<void>;

    beforeAll(async () => {
      restoreFlags = await setFlags(t, admin, { team_play: true });
    });
    afterAll(() => restoreFlags());

    it('is read by its slug and left out of the list, and is not a mode to play alone', async () => {
      const [modes, one] = await Promise.all(
        ['/modes', '/modes/teams'].map((path) =>
          client(t).get(path).set('Accept-Language', 'ar-EG'),
        ),
      );
      expect(modes.body.map((m: any) => m.slug)).not.toContain('teams');
      const teams = one.body;
      expect(teams).toMatchObject({ name: 'فريقين', isOfficial: true });
      expect(teams.rules.team).toEqual({
        enabled: true,
        size: 2,
        answer: 'captain',
      });
      const solo = await signUp(t);
      const res = await client(t, solo).post(`/quizzes/${quiz.id}/plays`, {
        version: quiz.publishedVersion,
        modeId: 'teams',
        answers: [],
        durationMs: 1000,
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('MODE_LIVE_ONLY');
    });

    it('the lobby: sides, captains, names, shuffle and clear', async () => {
      const tb = await table();
      const [a, b, c, d] = tb.seats;
      await chooseSides(tb);
      const sides = { [a.id]: 0, [b.id]: 0, [c.id]: 1, [d.id]: 1 };
      const told = await d.client.waitFor(
        'room:teams_changed',
        (p) => Object.keys(p.teams).length === 4,
      );
      expect(told.teams).toEqual(sides);
      // The first member of a side leads it until the side says otherwise.
      expect(told.teamInfo).toEqual([
        { team: 0, name: null, color: 'red', captainId: a.id },
        { team: 1, name: null, color: 'blue', captainId: c.id },
      ]);

      // A captain names the side; a member who is not the captain may not.
      expect(
        await d.client.emit('room:team_edit', {
          roomId: tb.roomId,
          team: 1,
          name: 'الصقور',
        }),
      ).toMatchObject({ ok: false, error: { code: 'NOT_CAPTAIN' } });
      const named = await c.client.emit('room:team_edit', {
        roomId: tb.roomId,
        team: 1,
        name: '  الصقور ',
      });
      expect(named).toMatchObject({ ok: true });
      expect(named.teamInfo[1]).toMatchObject({ name: 'الصقور' });
      await a.client.waitFor(
        'room:teams_changed',
        (p) => p.teamInfo?.[1].name === 'الصقور',
      );
      expect(
        await c.client.emit('room:team_edit', {
          roomId: tb.roomId,
          team: 1,
          name: 'إسرائيل',
        }),
      ).toMatchObject({ ok: false, error: { code: 'CONTENT_POLICY' } });
      expect(
        await c.client.emit('room:team_edit', {
          roomId: tb.roomId,
          team: 1,
          name: 'x'.repeat(25),
        }),
      ).toMatchObject({ ok: false, error: { code: 'BAD_REQUEST' } });

      // The armband: handed over by its holder, or by the host.
      const handed = await c.client.emit('room:team_edit', {
        roomId: tb.roomId,
        team: 1,
        captainId: d.id,
      });
      expect(handed.teamInfo[1].captainId).toBe(d.id);
      expect(
        await a.client.emit('room:team_edit', {
          roomId: tb.roomId,
          team: 1,
          captainId: a.id,
        }),
      ).toMatchObject({ ok: false, error: { code: 'BAD_REQUEST' } });

      // What a member who opens the room later reads.
      const state = await client(t, b.actor).get(`/rooms/${tb.roomId}`);
      expect(state.body.teams).toEqual(sides);
      expect(state.body.teamInfo).toEqual([
        { team: 0, name: null, color: 'red', captainId: a.id },
        { team: 1, name: 'الصقور', color: 'blue', captainId: d.id },
      ]);

      // Only the host deals or clears.
      expect(
        await b.client.emit('room:teams', {
          roomId: tb.roomId,
          action: 'shuffle',
        }),
      ).toMatchObject({ ok: false, error: { code: 'NOT_HOST' } });
      const dealt = await a.client.emit('room:teams', {
        roomId: tb.roomId,
        action: 'shuffle',
      });
      expect(dealt.ok).toBe(true);
      expect(Object.keys(dealt.teams).sort()).toEqual(
        tb.seats.map((s) => s.id).sort(),
      );
      expect(
        Object.values(dealt.teams).filter((side) => side === 0),
      ).toHaveLength(2);
      const cleared = await a.client.emit('room:teams', {
        roomId: tb.roomId,
        action: 'clear',
      });
      expect(cleared).toMatchObject({ ok: true, teams: {} });
      expect(cleared.teamInfo.map((i: any) => i.captainId)).toEqual([
        null,
        null,
      ]);
      // The name stays with the side.
      expect(cleared.teamInfo[1].name).toBe('الصقور');
    });

    it('does not start while a side has nobody, and seats the players nobody placed', async () => {
      const tb = await table(3);
      for (const s of tb.seats)
        await s.client.emit('room:team', { roomId: tb.roomId, team: 0 });
      expect(await start(tb)).toMatchObject({
        ok: false,
        error: { code: 'TEAM_EMPTY' },
      });
      await tb.host.client.emit('room:teams', {
        roomId: tb.roomId,
        action: 'clear',
      });
      const ack = await start(tb, { itemCount: 1 });
      expect(ack).toMatchObject({ ok: true });
      const started = await tb.seats[2].client.waitFor(
        'match:started',
        (p) => p.matchId === ack.matchId,
      );
      expect(
        started.teams.map((row: any) => row.members.length).sort(),
      ).toEqual([1, 2]);
      expect(started.teams.every((row: any) => row.captainId)).toBe(true);
      await tb.host.client.waitFor(
        'match:podium',
        (p) => p.matchId === ack.matchId,
        20_000,
      );
    }, 40_000);

    it('a whole match: proposals stay inside the team, the captain locks, the team scores', async () => {
      const tb = await table();
      const [a, b, c, d] = tb.seats;
      await chooseSides(tb);
      await c.client.emit('room:team_edit', {
        roomId: tb.roomId,
        team: 1,
        name: 'الصقور',
      });
      const ack = await start(tb);
      expect(ack).toMatchObject({ ok: true });
      const matchId = ack.matchId as string;
      const items = await itemsOf(matchId);
      const right = (i: number) => correctPayload(quiz.doc, items[i]);
      const wrong = (i: number) => wrongPayload(quiz.doc, items[i]);

      const started = await b.client.waitFor(
        'match:started',
        (p) => p.matchId === matchId,
      );
      expect(started.teams).toEqual([
        {
          team: 0,
          name: null,
          color: 'red',
          captainId: a.id,
          score: 0,
          rank: 1,
          streak: 0,
          members: [a.id, b.id],
        },
        {
          team: 1,
          name: 'الصقور',
          color: 'blue',
          captainId: c.id,
          score: 0,
          rank: 1,
          streak: 0,
          members: [c.id, d.id],
        },
      ]);

      const send = (s: Seat, event: string, itemIdx: number, body: object) =>
        question(s.client, matchId, itemIdx).then((q) =>
          s.client.emit(event, {
            matchId,
            itemIdx,
            seq: q.phaseSeq,
            ...body,
          }),
        );
      const suggest = (s: Seat, itemIdx: number, payload: object | null) =>
        send(s, 'match:suggest', itemIdx, { payload });
      const lock = (s: Seat, itemIdx: number, payload: object) =>
        send(s, 'match:answer', itemIdx, { answerId: randomUUID(), payload });

      // ── Question 0: a proposal, a lock on each side, an early close ──
      await question(d.client, matchId, 0);
      // qSeq is written just after the phase event.
      await sleep(150);
      expect(await suggest(b, 0, right(0))).toEqual({
        ok: true,
        status: 'accepted',
      });
      const heard = await a.client.waitFor(
        'match:team_suggestion',
        (p) => p.matchId === matchId && p.itemIdx === 0,
      );
      expect(heard).toMatchObject({
        team: 0,
        userId: b.id,
        payload: right(0),
      });
      // Only the captain answers for the team.
      expect(await lock(b, 0, right(0))).toMatchObject({
        ok: true,
        status: 'not_captain',
      });
      const snap = await b.client.emit('match:sync', { matchId });
      expect(snap.snapshot).toMatchObject({
        myTeam: 0,
        teamsLocked: [],
        teamAnswer: null,
        teamSuggestions: [{ userId: b.id, payload: right(0) }],
      });

      const openedAt = Date.now();
      expect(await lock(a, 0, right(0))).toMatchObject({
        ok: true,
        status: 'accepted',
      });
      const locked = await d.client.waitFor(
        'match:team_locked',
        (p) => p.matchId === matchId && p.itemIdx === 0 && p.team === 0,
      );
      expect(locked.byUserId).toBe(a.id);
      expect(locked).not.toHaveProperty('payload');
      expect(
        await b.client.waitFor(
          'match:team_answer',
          (p) => p.matchId === matchId && p.itemIdx === 0,
        ),
      ).toMatchObject({ team: 0, byUserId: a.id, payload: right(0) });
      expect(await suggest(b, 0, wrong(0))).toEqual({
        ok: true,
        status: 'team_locked',
      });
      expect(await lock(a, 0, wrong(0))).toMatchObject({ status: 'dup' });

      expect(await suggest(d, 0, wrong(0))).toMatchObject({
        status: 'accepted',
      });
      expect(await lock(c, 0, wrong(0))).toMatchObject({ status: 'accepted' });
      const first = await reveal(b.client, matchId, 0);
      // Both sides were in: the question did not wait for its five seconds.
      expect(Date.now() - openedAt).toBeLessThan(4000);
      expect(first.perTeam[0]).toMatchObject({
        team: 0,
        byUserId: a.id,
        auto: false,
        isCorrect: true,
        streak: 1,
      });
      expect(first.perTeam[0].points).toBeGreaterThan(0);
      expect(first.perTeam[1]).toMatchObject({
        team: 1,
        byUserId: c.id,
        isCorrect: false,
        points: 0,
      });
      expect(
        Object.fromEntries(
          first.perPlayer.map((r: any) => [r.userId, [r.isCorrect, r.points]]),
        ),
      ).toEqual({
        [a.id]: [true, 0],
        [b.id]: [true, 0],
        [c.id]: [false, 0],
        [d.id]: [false, 0],
      });

      // ── Question 1: a captain drops, the armband moves ──
      await question(d.client, matchId, 1);
      await sleep(150);
      c.client.close();
      const moved = await d.client.waitFor(
        'match:teams',
        (p) => p.matchId === matchId && p.teams[1].captainId === d.id,
      );
      expect(moved.teams[0].captainId).toBe(a.id);
      expect(await lock(d, 1, right(1))).toMatchObject({ status: 'accepted' });
      expect(await lock(a, 1, right(1))).toMatchObject({ status: 'accepted' });
      const second = await reveal(b.client, matchId, 1);
      expect(second.perTeam.map((r: any) => r.isCorrect)).toEqual([true, true]);
      expect(second.perTeam[0]).toMatchObject({ byUserId: a.id, streak: 2 });
      expect(second.perTeam[1]).toMatchObject({ byUserId: d.id, streak: 1 });

      // ── Question 2: nobody locks for side 0; the clock sends what it proposed ──
      await question(d.client, matchId, 2);
      await sleep(150);
      expect(await suggest(b, 2, right(2))).toMatchObject({
        status: 'accepted',
      });
      expect(await lock(d, 2, wrong(2))).toMatchObject({ status: 'accepted' });
      const third = await reveal(b.client, matchId, 2);
      expect(third.perTeam[0]).toMatchObject({
        team: 0,
        byUserId: b.id,
        auto: true,
        isCorrect: true,
        ms: 5000,
        streak: 3,
      });
      expect(third.perTeam[0].points).toBeGreaterThan(0);

      // ── Podium ──
      const podium = await b.client.waitFor(
        'match:podium',
        (p) => p.matchId === matchId,
        20_000,
      );
      const [red, blue] = podium.teams;
      expect(red).toMatchObject({ team: 0, rank: 1, captainId: a.id });
      expect(blue).toMatchObject({
        team: 1,
        rank: 2,
        name: 'الصقور',
        captainId: d.id,
      });
      expect(red.score).toBe(
        first.perTeam[0].points +
          second.perTeam[0].points +
          third.perTeam[0].points,
      );
      expect(blue.score).toBe(second.perTeam[1].points);
      expect(
        podium.standings.map((s: any) => [s.userId, s.rank, s.score]),
      ).toEqual([
        [a.id, 1, red.score],
        [b.id, 1, red.score],
        [c.id, 2, blue.score],
        [d.id, 2, blue.score],
      ]);
      expect(podium.xp[a.id]).toBe(podium.xp[b.id]);
      expect(podium.xp[c.id]).toBe(podium.xp[d.id]);
      expect(podium.awards.map((w: any) => w.key)).toContain('team_brain');

      // What one side proposed and locked never reached the other.
      for (const [s, side] of [
        [a, 0],
        [b, 0],
        [d, 1],
      ] as const)
        for (const event of ['match:team_suggestion', 'match:team_answer'])
          expect(
            eventsOf(s.client, event, matchId).every((p) => p.team === side),
          ).toBe(true);
      // b proposed twice and a's lock went to b: a heard two, b none.
      expect(eventsOf(a.client, 'match:team_suggestion', matchId)).toHaveLength(
        2,
      );
      expect(eventsOf(b.client, 'match:team_suggestion', matchId)).toHaveLength(
        0,
      );
      expect(eventsOf(b.client, 'match:team_answer', matchId)).toHaveLength(2);

      // The rows the match leaves: every member carries the team's result,
      // and each side has one answer per question, under whoever sent it.
      const rows = await t.prisma.matchPlayer.findMany({
        where: { matchId },
        select: {
          userId: true,
          team: true,
          finalScore: true,
          finalRank: true,
          bestStreak: true,
          xpAwarded: true,
        },
      });
      const row = (id: string) => rows.find((r) => r.userId === id)!;
      expect(row(a.id)).toMatchObject({
        team: 0,
        finalScore: red.score,
        finalRank: 1,
        bestStreak: 3,
        xpAwarded: podium.xp[a.id],
      });
      expect(row(d.id)).toMatchObject({
        team: 1,
        finalScore: blue.score,
        finalRank: 2,
        bestStreak: 1,
      });
      const answers = await t.prisma.answer.findMany({
        where: { matchId },
        orderBy: [{ itemIdx: 'asc' }, { userId: 'asc' }],
        select: { itemIdx: true, userId: true, isCorrect: true },
      });
      expect(answers).toHaveLength(6);
      expect(
        answers
          .filter((r) => r.itemIdx === 2)
          .map((r) => r.userId)
          .sort(),
      ).toEqual([b.id, d.id].sort());
      const match = await t.prisma.match.findUniqueOrThrow({
        where: { id: matchId },
        select: { status: true },
      });
      expect(match.status).toBe('FINISHED');

      // The sides are still the room's for the next match.
      const state = await client(t, b.actor).get(`/rooms/${tb.roomId}`);
      expect(state.body.teams).toMatchObject({ [b.id]: 0, [d.id]: 1 });
    }, 60_000);

    it('a player who comes in after the start joins the smaller side', async () => {
      const tb = await table(3);
      const [a, b, c] = tb.seats;
      for (const [s, team] of [
        [a, 0],
        [b, 0],
        [c, 1],
      ] as const)
        await s.client.emit('room:team', { roomId: tb.roomId, team });
      const ack = await start(tb, { itemCount: 2 });
      expect(ack).toMatchObject({ ok: true });
      const matchId = ack.matchId as string;
      await question(a.client, matchId, 0);

      const late = await signUp(t);
      const lc = await connect(t, late.accessToken);
      open.push(lc);
      const joined = await lc.emit('room:join', {
        roomId: tb.roomId,
        inviteCode: tb.r.code,
      });
      expect(joined.ok).toBe(true);
      expect(joined.match.myTeam).toBe(1);
      const table2 = await c.client.waitFor(
        'match:teams',
        (p) => p.matchId === matchId && p.teams[1].members.includes(late.id),
      );
      expect(table2.teams[1]).toMatchObject({
        captainId: c.id,
        members: [c.id, late.id],
      });
      expect(
        await c.client.waitFor(
          'match:player_joined',
          (p) => p.matchId === matchId && p.userId === late.id,
        ),
      ).toMatchObject({ role: 'PLAYER', team: 1 });
      await a.client.waitFor(
        'match:podium',
        (p) => p.matchId === matchId,
        30_000,
      );
    }, 60_000);
  });
});
