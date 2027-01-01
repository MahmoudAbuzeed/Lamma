import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, guest, setFlags, signUp } from '../kit/actors';
import { expectCode, seedGamePacks } from '../kit/content';
import { closeAll, fastPhases, openRoom, quiesce } from '../kit/live';
import type { GameClient } from '../kit/socket';
import { riddleSeasons } from '../../src/riddles/riddles';

export const COVERS = [
  'GET /riddles',
  'GET /riddles/table',
  'GET /riddles/{night}',
  'POST /riddles/{night}/answer',
  'GET /admin/riddles',
  'PUT /admin/riddles/{slug}',
];

type Json = Record<string, any>;

describe('nightly riddles (e2e)', () => {
  let t: TestApp;
  let restorePhases: () => void;
  let restoreFlags: () => Promise<void>;
  let admin: Actor;
  const open: GameClient[] = [];
  const [season] = riddleSeasons();
  /** A day, [days] from today. */
  const day = (days: number) =>
    new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const starts = (days: number) =>
    client(t, admin).put(`/admin/riddles/${season.slug}`, {
      firstNight: day(days),
    });
  const month = async (who: { accessToken?: string } = {}) => {
    const res = await client(t, who).get('/riddles');
    expect(res.status).toBe(200);
    return res.body as Json;
  };
  const nightOf = (n: number) => season.nights.find((x) => x.night === n)!;
  /** What answers night [n] right. */
  const right = async (who: Actor, n: number) => {
    const night = nightOf(n);
    if (night.kind === 'where') return night.point!;
    const res = await client(t, who).get(`/riddles/${n}`);
    expect(res.status).toBe(200);
    const options = res.body.doc.items[0].input.options as Json[];
    return { optionId: options.find((o) => o.text === night.answer)!.id };
  };
  const wrong = async (who: Actor, n: number) => {
    const ok = (await right(who, n)) as Json;
    return { optionId: 'abcd'.split('').find((x) => x !== ok.optionId) };
  };
  const answer = (who: Actor, n: number, payload: object, latencyMs?: number) =>
    client(t, who).post(`/riddles/${n}/answer`, {
      payload,
      ...(latencyMs !== undefined && { latencyMs }),
    });

  beforeAll(async () => {
    t = await createTestApp();
    restorePhases = fastPhases();
    await seedGamePacks(t.prisma);
    admin = await asAdmin(t);
    restoreFlags = await setFlags(t, admin, { ramadan_nights: true });
  });
  beforeEach(async () => {
    await resetThrottles(t);
    await t.prisma.riddleAnswer.deleteMany();
  });
  afterAll(async () => {
    closeAll(...open);
    await quiesce(t, open);
    await t.prisma.riddleAnswer.deleteMany();
    await t.prisma.riddleSeason.deleteMany();
    await restoreFlags();
    restorePhases();
    await t.close();
  });

  it('is not there while it is off, or far from its month', async () => {
    const player = await signUp(t);
    await starts(60);
    expect(await month()).toEqual({ season: null });
    expectCode(await client(t, player).get('/riddles/1'), 404, 'RIDDLES_OFF');
    await starts(-4);
    expect((await month()).season.slug).toBe(season.slug);
    const off = await setFlags(t, admin, { ramadan_nights: false });
    try {
      expect(await month()).toEqual({ season: null });
      expectCode(
        await client(t, player).get('/riddles/table'),
        404,
        'RIDDLES_OFF',
      );
    } finally {
      await off();
    }
  });

  it('counts down in the week before, with every night shut', async () => {
    const player = await signUp(t);
    await starts(3);
    const m = await month(player);
    expect(m.season).toMatchObject({ tonight: 0, finished: false, nights: 30 });
    expect(new Date(m.season.nextOpensAt).getTime()).toBeGreaterThan(
      Date.now(),
    );
    expect(m.season.firstOpensAt).toBe(m.season.nextOpensAt);
    expect(m.nights.every((n: Json) => n.state === 'locked' && !n.kind)).toBe(
      true,
    );
    expectCode(await client(t, player).get('/riddles/1'), 404, 'RIDDLE_LOCKED');
  });

  it('gives one answer a night, and the same result to the same answer sent twice', async () => {
    const player = await signUp(t);
    await starts(-4);
    const { tonight } = (await month()).season as { tonight: number };
    expect([4, 5]).toContain(tonight);
    expectCode(
      await client(t, player).get(`/riddles/${tonight + 1}`),
      404,
      'RIDDLE_LOCKED',
    );

    // A night that passed: half the points.
    const before = await client(t, player).get('/riddles/1');
    expect(before.body).toMatchObject({ night: 1, late: true, answer: null });
    expect(before.body.doc.items[0].prompt.text).toBe(nightOf(1).text);
    expect(JSON.stringify(before.body)).not.toContain('correct');
    expectCode(
      await answer(player, 1, { lat: 1, lng: 1 }),
      400,
      'RIDDLE_ANSWER_INVALID',
    );
    const first = await answer(player, 1, await right(player, 1));
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      isCorrect: true,
      points: 50,
      late: true,
      answer: nightOf(1).answer,
      fact: nightOf(1).fact,
    });
    const again = await answer(player, 1, await wrong(player, 1));
    expect(again.body).toEqual(first.body);
    expect((await client(t, player).get('/riddles/1')).body.answer).toEqual(
      first.body,
    );

    const miss = await answer(player, 2, await wrong(player, 2));
    expect(miss.body).toMatchObject({ isCorrect: false, points: 0 });
    expect(miss.body.reveal).toEqual(await right(player, 2));

    const m = await month(player);
    expect(m.me).toEqual({ points: 50, solved: 1 });
    expect(m.nights[0]).toEqual({
      night: 1,
      state: 'late',
      kind: 'verse',
      answer: { isCorrect: true, points: 50, late: true },
    });
    expect(m.nights[tonight - 1]).toMatchObject({
      state: 'open',
      answer: null,
    });
    expect(m.nights[tonight]).toMatchObject({ state: 'locked', kind: null });
    const me = await client(t, player).get('/me/progress');
    expect(me.body.xp).toBeGreaterThanOrEqual(10);
  });

  it('scores a hidden picture by how soon, and a place by how near', async () => {
    const player = await signUp(t);
    await starts(-8);
    const hidden = await client(t, player).get('/riddles/4');
    expect(hidden.body.kind).toBe('hidden');
    expect(hidden.body.preload[0]).toMatchObject({ id: 'p1', kind: 'image' });
    const soon = await answer(player, 4, await right(player, 4), 10_000);
    expect(soon.body.points).toBe(38);
    const place = await client(t, player).get('/riddles/6');
    expect(place.body.doc.format).toBe('MAP');
    expect(place.body.doc.items[0].input.correctPoint).toBeUndefined();
    const at = nightOf(6).point!;
    const near = await answer(player, 6, { lat: at.lat + 4, lng: at.lng });
    expect(near.body.isCorrect).toBe(true);
    expect(near.body.points).toBeLessThan(50);
    expect(near.body.points).toBeGreaterThan(20);
    expect(near.body.reveal.point).toEqual(at);
  });

  it("keeps a table for friends and one for a pinned room's players", async () => {
    const [a, b, stranger] = await Promise.all([
      signUp(t),
      signUp(t),
      signUp(t),
    ]);
    await starts(-4);
    await t.prisma.friendship.create({
      data: { requesterId: a.id, addresseeId: b.id, status: 'ACCEPTED' },
    });
    await answer(b, 1, await right(b, 1));
    await answer(b, 2, await right(b, 2));
    await answer(a, 1, await right(a, 1));
    await answer(stranger, 1, await right(stranger, 1));
    const friends = await client(t, a).get('/riddles/table');
    expect(
      friends.body.rows.map((r: Json) => [r.user.id, r.points, r.rank]),
    ).toEqual([
      [b.id, 100, 1],
      [a.id, 50, 2],
    ]);

    const r = await openRoom(t, a, [stranger]);
    open.push(...r.clients);
    expectCode(
      await client(t, a).get(`/riddles/table?roomId=${r.roomId}`),
      404,
      'ROOM_NOT_FOUND',
    );
    const pin = await client(t, a).post(`/rooms/${r.roomId}/pin`, {
      title: 'العيلة',
    });
    expect(pin.status).toBe(200);
    const family = await client(t, a).get(`/riddles/table?roomId=${r.roomId}`);
    expect(
      family.body.rows.map((x: Json) => [x.user.id, x.rank]).sort(),
    ).toEqual(
      [
        [a.id, 1],
        [stranger.id, 1],
      ].sort(),
    );
    expectCode(
      await client(t, b).get(`/riddles/table?roomId=${r.roomId}`),
      404,
      'ROOM_NOT_FOUND',
    );
  });

  it('a guest plays too; nobody plays without a session', async () => {
    const g = await guest(t);
    await starts(-4);
    expect((await answer(g, 1, await right(g, 1))).body.points).toBe(50);
    expect((await client(t, g).get('/riddles/table')).body.rows).toHaveLength(
      1,
    );
    expectCode(await client(t, {}).get('/riddles/1'), 401);
  });

  it('only an admin sets the first night, and not once somebody has answered', async () => {
    const player = await signUp(t);
    expectCode(await client(t, player).get('/admin/riddles'), 403);
    expectCode(
      await client(t, player).put(`/admin/riddles/${season.slug}`, {
        firstNight: day(0),
      }),
      403,
    );
    expect((await starts(-4)).body).toEqual({
      slug: season.slug,
      firstNight: day(-4),
    });
    const list = await client(t, admin).get('/admin/riddles');
    expect(list.body[0]).toMatchObject({
      slug: season.slug,
      firstNight: day(-4),
      expected: season.firstNight,
      answers: 0,
    });
    expectCode(
      await client(t, admin).put('/admin/riddles/nope', { firstNight: day(0) }),
      404,
      'RIDDLES_OFF',
    );
    await answer(player, 1, await right(player, 1));
    expectCode(await starts(-3), 409, 'RIDDLES_STARTED');
  });
});
