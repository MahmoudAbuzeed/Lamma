import type { Prisma } from '@prisma/client';
import { createTestApp, TestApp } from '../kit/app';
import { Actor, asAdmin, client, setFlags, signUp } from '../kit/actors';
import { connect, GameClient } from '../kit/socket';
import { fastPhases, OpenRoom, openRoom, quiesce } from '../kit/live';
import { AFLAM_MS } from '../../src/match/match.types';

/** Socket-only suite: the REST routes it touches are declared by rooms/modes/livekit files. */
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
  byId: Map<string, Seat>;
}

const waitPhase = (
  c: GameClient,
  matchId: string,
  phase: string,
  pred: (p: any) => boolean = () => true,
) =>
  c.waitFor(
    'match:phase',
    (p) => p.matchId === matchId && p.phase === phase && pred(p),
  );

const decode = (jwt: string) =>
  JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));

describe('socket aflam (e2e)', () => {
  let t: TestApp;
  let admin: Actor;
  let restorePhases: () => void;
  let modeId: string;
  let seededRules: Prisma.JsonObject;
  const prepBefore = AFLAM_MS.PREP;
  const open: GameClient[] = [];

  /** The mode's times for the matches started next; rules are frozen at start. */
  async function setTimes(aflam: {
    pickSeconds: number;
    actSeconds: number;
    resultSeconds: number;
  }) {
    await t.prisma.mode.update({
      where: { id: modeId },
      data: {
        rules: {
          ...seededRules,
          aflam: { ...(seededRules.aflam as object), ...aflam },
        },
      },
    });
  }

  async function table(
    settings: Record<string, unknown> = {},
    size = 4,
  ): Promise<Table> {
    const actors = await Promise.all(
      Array.from({ length: size }, () => signUp(t)),
    );
    const r = await openRoom(t, actors[0], actors.slice(1), {
      settings: { maxPlayers: 8, videoEnabled: true, ...settings },
    });
    open.push(...r.clients);
    const seats = actors.map((actor, i) => ({
      id: actor.id,
      actor,
      client: r.clients[i],
    }));
    return {
      r,
      roomId: r.roomId,
      seats,
      host: seats[0],
      byId: new Map(seats.map((s) => [s.id, s])),
    };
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

  async function startMatch(tb: Table, opts: Record<string, unknown> = {}) {
    const ack = await tb.host.client.emit('room:start', {
      roomId: tb.roomId,
      modeId: 'aflam',
      ...opts,
    });
    expect(ack).toMatchObject({ ok: true });
    return ack.matchId as string;
  }

  /** Who does what in a turn, read from its AFLAM_PICK. */
  async function turnOf(tb: Table, matchId: string, turnIdx: number) {
    const phase = await waitPhase(
      tb.host.client,
      matchId,
      'AFLAM_PICK',
      (p) => p.aflam?.turnIdx === turnIdx,
    );
    const side = (team: number) =>
      tb.seats.filter((_s, i) => (i < 2 ? 0 : 1) === team);
    const actor = tb.byId.get(phase.aflam.actorUserId)!;
    return {
      phase,
      team: phase.aflam.team as 0 | 1,
      actor,
      guessers: side(phase.aflam.team).filter((s) => s !== actor),
      pickers: side(phase.aflam.pickingTeam),
    };
  }

  const pickFirst = async (
    matchId: string,
    turnIdx: number,
    picker: Seat,
  ): Promise<{ id: string; title: string; kind: string; origin: string }> => {
    const offer = await picker.client.waitFor(
      'match:aflam_suggestions',
      (p) => p.matchId === matchId && p.turnIdx === turnIdx,
    );
    expect(
      await picker.client.emit('match:aflam_pick', {
        matchId,
        turnIdx,
        titleId: offer.titles[0].id,
      }),
    ).toMatchObject({ ok: true, status: 'picked' });
    return offer.titles[0];
  };

  const resultOf = (c: GameClient, matchId: string, turnIdx: number) =>
    waitPhase(
      c,
      matchId,
      'AFLAM_RESULT',
      (p) => p.aflam.turnIdx === turnIdx,
    ).then((p) => p.aflam);

  beforeAll(async () => {
    t = await createTestApp();
    restorePhases = fastPhases();
    AFLAM_MS.PREP = 100;
    admin = await asAdmin(t);
    const mode = await t.prisma.mode.findUniqueOrThrow({
      where: { slug: 'aflam' },
    });
    modeId = mode.id;
    seededRules = mode.rules as Prisma.JsonObject;
  });

  afterAll(async () => {
    AFLAM_MS.PREP = prepBefore;
    restorePhases();
    await t.prisma.mode.update({
      where: { id: modeId },
      data: { rules: seededRules },
    });
    await quiesce(t, open);
    await t.close();
  });

  describe('while its switch is off', () => {
    it('is not listed, reads off in the public flags and cannot be started', async () => {
      const modes = await client(t).get('/modes');
      expect(modes.body.map((m: any) => m.slug)).not.toContain('aflam');
      const flags = await client(t).get('/feature-flags');
      expect(flags.body.find((f: any) => f.key === 'aflam')).toMatchObject({
        enabled: false,
      });
      const tb = await table();
      const ack = await tb.host.client.emit('room:start', {
        roomId: tb.roomId,
        modeId: 'aflam',
      });
      expect(ack).toMatchObject({ ok: false, error: { code: 'AFLAM_OFF' } });
    });
  });

  describe('with its switch on', () => {
    let restoreFlags: () => Promise<void>;

    beforeAll(async () => {
      restoreFlags = await setFlags(t, admin, { aflam: true });
    });
    afterAll(() => restoreFlags());

    it('is listed as a mode that plays no quiz, under its Arabic name', async () => {
      const modes = await client(t)
        .get('/modes')
        .set('Accept-Language', 'ar-EG');
      const aflam = modes.body.find((m: any) => m.slug === 'aflam');
      expect(aflam).toMatchObject({
        name: 'أفلام',
        isOfficial: true,
        applicableFormats: [],
      });
      expect(aflam.rules.aflam).toMatchObject({ enabled: true });
      expect(aflam.rules.team).toMatchObject({ enabled: true });
      const flags = await client(t).get('/feature-flags');
      expect(flags.body.find((f: any) => f.key === 'aflam')).toMatchObject({
        enabled: true,
      });
    });

    it('players take sides in the lobby, the host may move anyone, and the room is told', async () => {
      const tb = await table();
      const [a, b, c] = tb.seats;
      expect(
        await b.client.emit('room:team', { roomId: tb.roomId, team: 1 }),
      ).toEqual({ ok: true, teams: { [b.id]: 1 } });
      const told = await c.client.waitFor(
        'room:teams_changed',
        (p) => p.teams[b.id] === 1,
      );
      expect(told.teams).toEqual({ [b.id]: 1 });
      // Only the host places someone else.
      expect(
        await b.client.emit('room:team', {
          roomId: tb.roomId,
          team: 0,
          userId: c.id,
        }),
      ).toMatchObject({ ok: false, error: { code: 'NOT_HOST' } });
      expect(
        await a.client.emit('room:team', {
          roomId: tb.roomId,
          team: 0,
          userId: b.id,
        }),
      ).toEqual({ ok: true, teams: { [b.id]: 0 } });
      expect(
        await a.client.emit('room:team', { roomId: tb.roomId, team: 2 }),
      ).toMatchObject({ ok: false, error: { code: 'BAD_REQUEST' } });
      expect(
        await b.client.emit('room:team', { roomId: tb.roomId, team: null }),
      ).toEqual({ ok: true, teams: {} });
      await a.client.emit('room:team', { roomId: tb.roomId, team: 1 });
      const state = await client(t, a.actor).get(`/rooms/${tb.roomId}`);
      expect(state.body.teams).toEqual({ [a.id]: 1 });
    });

    it('needs two players on each side and a room with video', async () => {
      const three = await table({}, 3);
      expect(
        await three.host.client.emit('room:start', {
          roomId: three.roomId,
          modeId: 'aflam',
        }),
      ).toMatchObject({ ok: false, error: { code: 'AFLAM_TEAMS' } });

      const lopsided = await table();
      for (const [i, s] of lopsided.seats.entries())
        await s.client.emit('room:team', {
          roomId: lopsided.roomId,
          team: i === 3 ? 1 : 0,
        });
      expect(
        await lopsided.host.client.emit('room:start', {
          roomId: lopsided.roomId,
          modeId: 'aflam',
        }),
      ).toMatchObject({ ok: false, error: { code: 'AFLAM_TEAMS' } });

      const audio = await table({ videoEnabled: false });
      expect(
        await audio.host.client.emit('room:start', {
          roomId: audio.roomId,
          modeId: 'aflam',
        }),
      ).toMatchObject({ ok: false, error: { code: 'AFLAM_NEEDS_VIDEO' } });

      // A target outside 3..30 is refused before the sides are counted.
      expect(
        await three.host.client.emit('room:start', {
          roomId: three.roomId,
          modeId: 'aflam',
          targetScore: 99,
        }),
      ).toMatchObject({ ok: false, error: { code: 'BAD_REQUEST' } });
    });

    it('plays a whole game: sides, secret titles, every way a turn ends, the win and the records', async () => {
      await setTimes({ pickSeconds: 30, actSeconds: 60, resultSeconds: 0.6 });
      const tb = await table();
      await chooseSides(tb);
      const matchId = await startMatch(tb, { targetScore: 3 });
      const host = tb.host.client;

      const started = await host.waitFor(
        'match:started',
        (p) => p.matchId === matchId,
      );
      expect(started).toMatchObject({
        quiz: null,
        mode: { slug: 'aflam' },
        finale: false,
        aflam: { targetScore: 3, scores: [0, 0] },
      });
      expect(started.rules.aflam).toMatchObject({
        targetScore: 3,
        hints: true,
      });
      expect(
        started.teams.map((x: any) => [x.team, [...x.members].sort()]),
      ).toEqual([
        [0, [tb.seats[0].id, tb.seats[1].id].sort()],
        [1, [tb.seats[2].id, tb.seats[3].id].sort()],
      ]);
      const first = started.aflam.firstTeam as 0 | 1;

      // ── Turn 0: a title from the list, a wrong typed guess, then the right one.
      const t0 = await turnOf(tb, matchId, 0);
      expect(t0.team).toBe(first);
      expect(t0.phase.aflam).toMatchObject({
        pickingTeam: 1 - first,
        scores: [0, 0],
        targetScore: 3,
      });
      const guesser = t0.guessers[0];
      expect(
        await guesser.client.emit('match:aflam_pick', {
          matchId,
          turnIdx: 0,
          title: 'فيلم من عندي',
        }),
      ).toEqual({ ok: true, status: 'not_picker' });
      expect(
        await t0.pickers[0].client.emit('match:aflam_suggest', {
          matchId,
          turnIdx: 0,
        }),
      ).toMatchObject({ ok: true, status: 'ok', reshufflesLeft: 2 });
      const fresh = await t0.pickers[1].client.waitFor(
        'match:aflam_suggestions',
        (p) => p.matchId === matchId && p.reshufflesLeft === 2,
      );
      const picked = fresh.titles[0];
      expect(
        await t0.pickers[1].client.emit('match:aflam_pick', {
          matchId,
          turnIdx: 0,
          titleId: picked.id,
        }),
      ).toEqual({ ok: true, status: 'picked' });

      const act = await waitPhase(host, matchId, 'AFLAM_ACT');
      expect(act.aflam).toMatchObject({
        turnIdx: 0,
        team: first,
        actorUserId: t0.actor.id,
        prepMs: 100,
        hint: {
          kind: picked.kind,
          origin: picked.origin,
          words: picked.title.split(' ').length,
        },
      });
      expect(act.endsAt - act.startedAt).toBe(60_100);
      for (const s of [...t0.pickers, t0.actor])
        expect(
          await s.client.waitFor(
            'match:aflam_secret',
            (p) => p.matchId === matchId && p.turnIdx === 0,
          ),
        ).toMatchObject({
          title: picked.title,
          source: 'list',
          pickedBy: t0.pickers[1].id,
        });

      // Each member's own view of the turn; the guesser's has no title.
      const views = new Map<string, any>();
      for (const s of tb.seats) {
        const ack = await s.client.emit('match:resync', { matchId });
        views.set(s.id, ack.snapshot.aflam);
      }
      expect(views.get(t0.actor.id)).toMatchObject({
        myPart: 'actor',
        myTeam: first,
        secret: { title: picked.title },
      });
      expect(views.get(t0.pickers[0].id)).toMatchObject({
        myPart: 'picker',
        secret: { title: picked.title },
      });
      expect(views.get(guesser.id)).toMatchObject({
        myPart: 'guesser',
        secret: null,
        suggestions: null,
        hint: { kind: picked.kind },
      });
      const rest = await client(t, guesser.actor).get(`/matches/${matchId}`);
      expect(rest.body).toMatchObject({ phase: 'AFLAM_ACT', quizId: null });
      expect(rest.body.aflam.secret).toBeNull();

      // On stage the actor's call token carries the camera and no microphone.
      const stage = await client(t, t0.actor.actor).post(
        `/rooms/${tb.roomId}/livekit/token`,
      );
      expect(decode(stage.body.token).video.canPublishSources).toEqual([
        'camera',
      ]);
      const seated = await client(t, guesser.actor).post(
        `/rooms/${tb.roomId}/livekit/token`,
      );
      expect(decode(seated.body.token).video.canPublishSources).toBeUndefined();

      // Only a teammate of the actor guesses.
      for (const s of [t0.actor, t0.pickers[0]])
        expect(
          await s.client.emit('match:aflam_guess', {
            matchId,
            turnIdx: 0,
            text: picked.title,
          }),
        ).toEqual({ ok: true, status: 'not_guesser' });
      expect(
        await guesser.client.emit('match:aflam_guess', {
          matchId,
          turnIdx: 0,
          text: 'مش عارف خالص',
        }),
      ).toEqual({ ok: true, status: 'wrong' });
      expect(
        await t0.pickers[0].client.waitFor(
          'match:aflam_guessed',
          (p) => p.matchId === matchId,
        ),
      ).toMatchObject({ turnIdx: 0, userId: guesser.id, text: 'مش عارف خالص' });

      // Nothing the guesser's socket received so far names the title.
      expect(
        guesser.client.events.filter((e) =>
          JSON.stringify(e.payload ?? null).includes(picked.title),
        ),
      ).toEqual([]);
      expect(
        guesser.client.events.some((e) =>
          ['match:aflam_secret', 'match:aflam_suggestions'].includes(e.event),
        ),
      ).toBe(false);

      expect(
        await guesser.client.emit('match:aflam_guess', {
          matchId,
          turnIdx: 0,
          text: picked.title,
        }),
      ).toEqual({ ok: true, status: 'correct' });
      const scores: [number, number] = [0, 0];
      scores[t0.team] += 1;
      expect(await resultOf(guesser.client, matchId, 0)).toMatchObject({
        title: picked.title,
        outcome: 'guessed',
        guessedBy: guesser.id,
        actorUserId: t0.actor.id,
        scores,
      });
      const after = await client(t, t0.actor.actor).post(
        `/rooms/${tb.roomId}/livekit/token`,
      );
      expect(decode(after.body.token).video.canPublishSources).toBeUndefined();

      // ── Turn 1: a typed title, and the actor confirms a guess said aloud.
      const t1 = await turnOf(tb, matchId, 1);
      expect(t1.team).toBe(1 - first);
      expect(
        await t1.pickers[0].client.emit('match:aflam_pick', {
          matchId,
          turnIdx: 1,
          title: 'رحلة إلى إسرائيل',
        }),
      ).toEqual({ ok: true, status: 'refused', reason: 'policy' });
      expect(
        await t1.pickers[0].client.emit('match:aflam_pick', {
          matchId,
          turnIdx: 1,
          title: 'حكاية من الحارة',
          kind: 'series',
          origin: 'arab',
        }),
      ).toEqual({ ok: true, status: 'picked' });
      expect(
        (await waitPhase(host, matchId, 'AFLAM_ACT', (p) => p.itemIdx === 1))
          .aflam.hint,
      ).toEqual({ kind: 'series', origin: 'arab', words: 3 });
      expect(
        await t1.guessers[0].client.emit('match:aflam_correct', {
          matchId,
          turnIdx: 1,
        }),
      ).toEqual({ ok: true, status: 'not_actor' });
      expect(
        await t1.actor.client.emit('match:aflam_correct', {
          matchId,
          turnIdx: 1,
          userId: t1.guessers[0].id,
        }),
      ).toEqual({ ok: true, status: 'ok' });
      scores[t1.team] += 1;
      expect(await resultOf(host, matchId, 1)).toMatchObject({
        title: 'حكاية من الحارة',
        source: 'typed',
        outcome: 'guessed',
        guessedBy: t1.guessers[0].id,
        scores,
      });

      // ── Turn 2: the other player of the first side acts, and gives up.
      const t2 = await turnOf(tb, matchId, 2);
      expect(t2.team).toBe(first);
      expect(t2.actor.id).not.toBe(t0.actor.id);
      await pickFirst(matchId, 2, t2.pickers[0]);
      await waitPhase(host, matchId, 'AFLAM_ACT', (p) => p.itemIdx === 2);
      expect(
        await t2.actor.client.emit('match:aflam_pass', { matchId, turnIdx: 2 }),
      ).toEqual({ ok: true, status: 'ok' });
      expect(await resultOf(host, matchId, 2)).toMatchObject({
        outcome: 'passed',
        guessedBy: null,
        scores,
      });

      // ── Turns 3 to 5: the actor confirms each.
      for (const turnIdx of [3, 4, 5]) {
        const turn = await turnOf(tb, matchId, turnIdx);
        await pickFirst(matchId, turnIdx, turn.pickers[0]);
        await waitPhase(
          host,
          matchId,
          'AFLAM_ACT',
          (p) => p.itemIdx === turnIdx,
        );
        expect(
          await turn.actor.client.emit('match:aflam_correct', {
            matchId,
            turnIdx,
          }),
        ).toEqual({ ok: true, status: 'ok' });
        scores[turn.team] += 1;
        expect(await resultOf(host, matchId, turnIdx)).toMatchObject({
          outcome: 'guessed',
          guessedBy: null,
          scores,
        });
      }

      // The second side holds three after both had three turns.
      const winner = (1 - first) as 0 | 1;
      expect(scores[winner]).toBe(3);
      expect(scores[first]).toBe(2);
      const podium = await host.waitFor(
        'match:podium',
        (p) => p.matchId === matchId,
      );
      expect(podium.aflam).toMatchObject({ winnerTeam: winner, scores });
      expect(podium.aflam.turns.map((x: any) => x.outcome)).toEqual([
        'guessed',
        'guessed',
        'passed',
        'guessed',
        'guessed',
        'guessed',
      ]);
      expect(podium.recapPending).toBe(false);
      for (const s of podium.standings)
        expect(s.rank).toBe(s.team === winner ? 1 : 2);
      expect(
        podium.standings.slice(0, 2).every((s: any) => s.team === winner),
      ).toBe(true);
      expect(podium.awards.map((a: any) => a.key)).toEqual(
        expect.arrayContaining(['best_actor', 'quick_scene', 'sharp_eye']),
      );
      await t1.actor.client.waitFor('progress', (p) => p.xp > 0);
      await waitPhase(host, matchId, 'ENDED');

      const match = await t.prisma.match.findUniqueOrThrow({
        where: { id: matchId },
        include: {
          players: true,
          aflamTurns: { orderBy: { turnIdx: 'asc' } },
        },
      });
      expect(match).toMatchObject({
        status: 'FINISHED',
        quizId: null,
        quizVersion: 0,
        kind: 'ROOM',
      });
      expect(match.players).toHaveLength(4);
      for (const p of match.players) {
        const won = p.team === winner;
        expect(p.finalRank).toBe(won ? 1 : 2);
        expect(p.xpAwarded).toBe(20 + (won ? 30 : 0) + 5 * p.finalScore);
        expect(podium.xp[p.userId]).toBe(p.xpAwarded);
      }
      expect(match.players.reduce((sum, p) => sum + p.finalScore, 0)).toBe(5);
      expect(
        match.aflamTurns.map((x) => [x.turnIdx, x.team, x.outcome]),
      ).toEqual([
        [0, first, 'guessed'],
        [1, 1 - first, 'guessed'],
        [2, first, 'passed'],
        [3, 1 - first, 'guessed'],
        [4, first, 'guessed'],
        [5, 1 - first, 'guessed'],
      ]);
      expect(match.aflamTurns[0]).toMatchObject({
        actorId: t0.actor.id,
        pickedById: t0.pickers[1].id,
        titleId: picked.id,
        title: picked.title,
        source: 'list',
        guessedById: guesser.id,
      });
      expect(match.aflamTurns[1]).toMatchObject({
        titleId: null,
        title: 'حكاية من الحارة',
        source: 'typed',
        guessedById: t1.guessers[0].id,
      });

      // The room is back in its lobby with the sides it played.
      const room = await client(t, tb.host.actor).get(`/rooms/${tb.roomId}`);
      expect(room.body.room.currentMatchId).toBeNull();
      expect(Object.keys(room.body.teams)).toHaveLength(4);
    });

    it('names a title itself, ends a turn on time, and lets the host put the result right', async () => {
      await setTimes({ pickSeconds: 0.7, actSeconds: 1, resultSeconds: 3 });
      const tb = await table();
      await chooseSides(tb);
      // Over REST, with nothing but the mode.
      const res = await client(t, tb.host.actor).post(
        `/rooms/${tb.roomId}/start`,
        { modeId: 'aflam' },
      );
      expect(res.status).toBe(201);
      const matchId = res.body.matchId as string;
      const host = tb.host.client;
      const t0 = await turnOf(tb, matchId, 0);
      const offer = await t0.pickers[0].client.waitFor(
        'match:aflam_suggestions',
        (p) => p.matchId === matchId,
      );
      const secret = await t0.actor.client.waitFor(
        'match:aflam_secret',
        (p) => p.matchId === matchId,
      );
      expect(secret).toMatchObject({ source: 'auto', pickedBy: null });
      expect(offer.titles.map((x: any) => x.title)).toContain(secret.title);

      const timedOut = await resultOf(host, matchId, 0);
      expect(timedOut).toMatchObject({
        title: secret.title,
        outcome: 'timeout',
        guessedBy: null,
        scores: [0, 0],
        ms: 1000,
      });
      expect(
        await t0.guessers[0].client.emit('match:aflam_guess', {
          matchId,
          turnIdx: 0,
          text: secret.title,
        }),
      ).toEqual({ ok: true, status: 'late' });

      // Their side says it had the title: the host gives the point.
      expect(
        await t0.guessers[0].client.emit('match:aflam_override', {
          matchId,
          turnIdx: 0,
          guessed: true,
        }),
      ).toMatchObject({ ok: false, error: { code: 'NOT_HOST' } });
      const scores: [number, number] = [0, 0];
      scores[t0.team] = 1;
      expect(
        await host.emit('match:aflam_override', {
          matchId,
          turnIdx: 0,
          guessed: true,
        }),
      ).toEqual({ ok: true, status: 'ok', scores });
      const corrected = await waitPhase(
        t0.pickers[0].client,
        matchId,
        'AFLAM_RESULT',
        (p) => p.aflam.corrected === true,
      );
      expect(corrected.aflam).toMatchObject({
        outcome: 'guessed',
        scores,
        overriddenBy: tb.host.id,
        title: secret.title,
      });
      expect(
        await host.emit('match:aflam_override', {
          matchId,
          turnIdx: 0,
          guessed: true,
        }),
      ).toEqual({ ok: true, status: 'unchanged', scores });
      const row = await t.prisma.aflamTurn.findUniqueOrThrow({
        where: { matchId_turnIdx: { matchId, turnIdx: 0 } },
      });
      expect(row).toMatchObject({ outcome: 'guessed', source: 'auto' });

      // The host stops the game; the room stays open.
      expect(await host.emit('match:end', { matchId })).toMatchObject({
        ok: true,
        phase: 'ABORTED',
      });
      await waitPhase(t0.actor.client, matchId, 'ABORTED');
      const match = await t.prisma.match.findUniqueOrThrow({
        where: { id: matchId },
        include: { players: true },
      });
      expect(match.status).toBe('ABORTED');
      expect(
        match.players.find((p) => p.userId === t0.actor.id)?.finalScore,
      ).toBe(1);
    });

    it('a player who comes back mid-turn reads the turn as their part allows', async () => {
      await setTimes({ pickSeconds: 30, actSeconds: 60, resultSeconds: 0.6 });
      const tb = await table();
      await chooseSides(tb);
      const matchId = await startMatch(tb);
      const t0 = await turnOf(tb, matchId, 0);
      const picked = await pickFirst(matchId, 0, t0.pickers[0]);
      await waitPhase(tb.host.client, matchId, 'AFLAM_ACT');

      const rejoin = async (seat: Seat) => {
        seat.client.close();
        const c = await connect(t, seat.actor.accessToken);
        open.push(c);
        const ack = await c.emit('room:join', { roomId: tb.roomId });
        expect(ack).toMatchObject({ ok: true });
        seat.client = c;
        return ack.match.aflam;
      };
      const guesser = t0.guessers[0];
      const asGuesser = await rejoin(guesser);
      expect(asGuesser).toMatchObject({
        myPart: 'guesser',
        secret: null,
        turn: { turnIdx: 0, actorUserId: t0.actor.id },
        hint: { kind: picked.kind },
        prepMs: 100,
      });
      expect(JSON.stringify(asGuesser)).not.toContain(picked.title);
      expect(await rejoin(t0.pickers[1])).toMatchObject({
        myPart: 'picker',
        secret: { title: picked.title, pickedBy: t0.pickers[0].id },
      });

      // Back in the game: the guesser's typed answer still counts.
      expect(
        await guesser.client.emit('match:aflam_guess', {
          matchId,
          turnIdx: 0,
          text: picked.title,
        }),
      ).toEqual({ ok: true, status: 'correct' });
      // A seat's client is the one it holds now, the host's included.
      expect(await resultOf(tb.host.client, matchId, 0)).toMatchObject({
        outcome: 'guessed',
        guessedBy: guesser.id,
      });
      expect(await tb.host.client.emit('match:end', { matchId })).toMatchObject(
        { ok: true },
      );
    });
  });
});
