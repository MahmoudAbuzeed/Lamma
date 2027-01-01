import '../kit/money';
import sharp from 'sharp';
import { diffPhotos } from '../../src/boards/differences';
import { drawWords } from '../../src/boards/draw';
import { DECOR, DECOR_FLAG } from '../../src/decor/decor';
import { GAME_SETS_FLAG } from '../../src/games/sets';
import { OCCASION_FLAG } from '../../src/occasion/occasion';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, setFlags, signUp } from '../kit/actors';
import { expectCode, until } from '../kit/content';
import { RC_SECRET } from '../kit/env';
import { fastPhases, openRoom, quiesce } from '../kit/live';
import type { GameClient } from '../kit/socket';

export const COVERS = [
  'GET /decor',
  'PUT /decor/wearing',
  'POST /decor/{key}/buy',
  'GET /occasions/mine',
  'PUT /occasions/{quizId}',
  'POST /admin/billing/users/{id}/grant-kit',
];

type Json = Record<string, any>;

describe('decorations, extra sets and occasion kits (e2e)', () => {
  let t: TestApp;
  let admin: Actor;
  let restorePhases: () => void;
  const sockets: GameClient[] = [];

  const as = (who?: Actor) => client(t, who);
  const flags = async (on: boolean) => {
    await resetThrottles(t);
    await setFlags(t, admin, {
      [DECOR_FLAG]: on,
      [GAME_SETS_FLAG]: on,
      [OCCASION_FLAG]: on,
    });
  };
  const room = async (host: Actor, others: Actor[], body: Json = {}) => {
    const r = await openRoom(t, host, others, body);
    sockets.push(...r.clients);
    return r;
  };
  const stateOf = async (who: Actor, roomId: string) => {
    const res = await as(who).get(`/rooms/${roomId}`);
    expect(res.status).toBe(200);
    return res.body as Json;
  };
  const withPlan = async (name?: string) => {
    const who = await signUp(t, { name });
    const granted = await as(admin).post(
      `/admin/billing/users/${who.id}/grant-days`,
      { days: 3, reason: 'e2e' },
    );
    expect(granted.status).toBe(201);
    return who;
  };

  beforeAll(async () => {
    t = await createTestApp();
    restorePhases = fastPhases();
    admin = await asAdmin(t);
    await flags(true);
  });
  beforeEach(() => resetThrottles(t));
  afterAll(async () => {
    await quiesce(t, sockets);
    restorePhases();
    await flags(false);
    await t.close();
  });

  describe('decorations for coins', () => {
    const frame = DECOR.find((d) => d.kind === 'frame')!;
    const table = DECOR.find((d) => d.kind === 'table')!;
    const win = DECOR.find((d) => d.kind === 'celebration')!;
    const rich = async (coins: number) => {
      const who = await signUp(t);
      await t.prisma.user.update({ where: { id: who.id }, data: { coins } });
      return who;
    };

    it('are not there while the shop is off, and nobody wears them', async () => {
      const who = await rich(1000);
      await as(who).post(`/decor/${frame.key}/buy`, {});
      await setFlags(t, admin, { [DECOR_FLAG]: false });
      expectCode(await as(who).get('/decor'), 404, 'DECOR_NOT_FOUND');
      expectCode(
        await as(who).post(`/decor/${table.key}/buy`, {}),
        404,
        'DECOR_NOT_FOUND',
      );
      const r = await room(who, []);
      expect(await stateOf(who, r.roomId)).toMatchObject({
        table: null,
        players: [{ frame: null, celebration: null }],
      });
      await setFlags(t, admin, { [DECOR_FLAG]: true });
    });

    it('needs an account, and shows the prices, the coins and nothing owned', async () => {
      expect((await as().get('/decor')).status).toBe(401);
      const who = await rich(75);
      await t.prisma.user.update({
        where: { id: who.id },
        data: { locale: 'en' },
      });
      const res = await as(who).get('/decor');
      expect(res.status).toBe(200);
      expect(res.body.coins).toBe(75);
      expect(res.body.wearing).toEqual({
        frame: null,
        table: null,
        celebration: null,
      });
      expect(res.body.items).toHaveLength(DECOR.length);
      expect(res.body.items[0]).toEqual({
        ...DECOR[0],
        name: 'Beads',
        owned: false,
      });
    });

    it('takes the coins once, puts it on, and refuses what coins do not cover', async () => {
      const who = await rich(frame.price + 10);
      const both = await Promise.all([
        as(who).post(`/decor/${frame.key}/buy`, {}),
        as(who).post(`/decor/${frame.key}/buy`, {}),
      ]);
      expect(both.map((r) => r.status)).toEqual([201, 201]);
      const shop = (await as(who).get('/decor')).body as Json;
      expect(shop.coins).toBe(10);
      expect(shop.wearing.frame).toBe(frame.key);
      expect(
        shop.items.filter((i: Json) => i.owned).map((i: Json) => i.key),
      ).toEqual([frame.key]);

      const poor = await as(who).post(`/decor/${table.key}/buy`, {});
      expectCode(poor, 400, 'NOT_ENOUGH_COINS');
      expect(poor.body.params).toEqual({ price: table.price });
      expect((await as(who).get('/decor')).body).toMatchObject({
        coins: 10,
        wearing: { table: null },
      });
      await resetThrottles(t);
      expectCode(
        await as(who).post('/decor/frame-nope/buy', {}),
        404,
        'DECOR_NOT_FOUND',
      );
    });

    it('wears only what is owned, and takes off with null', async () => {
      const who = await rich(1000);
      await as(who).post(`/decor/${frame.key}/buy`, {});
      await as(who).post(`/decor/${win.key}/buy`, {});
      expectCode(
        await as(who).put('/decor/wearing', { table: table.key }),
        400,
        'DECOR_NOT_OWNED',
      );
      // A frame is not a table, owned or not.
      const wrong = await as(who).put('/decor/wearing', { table: frame.key });
      expect(wrong.status).toBe(400);
      const off = await as(who).put('/decor/wearing', { frame: null });
      expect(off.status).toBe(200);
      expect(off.body.wearing).toEqual({
        frame: null,
        table: null,
        celebration: win.key,
      });
    });

    it('are seen by the whole room: the host lays the table', async () => {
      const [host, friend] = [await rich(1000), await rich(1000)];
      await as(host).post(`/decor/${table.key}/buy`, {});
      await as(friend).post(`/decor/${frame.key}/buy`, {});
      await as(friend).post(`/decor/${table.key}/buy`, {});
      const r = await room(host, [friend]);
      const shown = await stateOf(host, r.roomId);
      expect(shown.table).toBe(table.key);
      const players = shown.players as Json[];
      expect(players.find((p) => p.userId === friend.id)).toMatchObject({
        frame: frame.key,
        celebration: null,
      });
      expect(players.find((p) => p.userId === host.id)!.frame).toBeNull();
    });
  });

  describe('extra sets of the games', () => {
    it('are listed on their games only while their flag is on', async () => {
      const on = (await as().get('/games')).body as Json;
      const draw = on.boards.find((b: Json) => b.key === 'draw-and-guess');
      expect(draw.sets).toMatchObject([
        {
          key: 'masri',
          itemCount: drawWords('masri').length,
          isPremium: true,
          solo: false,
        },
      ]);
      await setFlags(t, admin, { [GAME_SETS_FLAG]: false });
      const off = (await as().get('/games')).body as Json;
      for (const card of [...off.games, ...off.boards])
        expect(card.sets).toEqual([]);
      await setFlags(t, admin, { [GAME_SETS_FLAG]: true });
    });

    it('a photo set is played alone by a plan only, and its round is no dare', async () => {
      const ids = diffPhotos('market').map((p) => p.id);
      expect(ids.length).toBeGreaterThanOrEqual(5);
      const start = (who: Actor, set?: string) =>
        as(who).post('/boards/spot-the-difference/plays', set ? { set } : {});
      const free = await signUp(t);
      expectCode(await start(free, 'market'), 403, 'PREMIUM_REQUIRED');
      const own = await start(free);
      expect(own.status).toBe(201);
      expect(ids).not.toContain(own.body.photo.id);
      const pro = await withPlan();
      const res = await start(pro, 'market');
      expect(res.status).toBe(201);
      expect(ids).toContain(res.body.photo.id);
      const done = await as(pro).post(
        `/boards/plays/${res.body.playId}/finish`,
        {},
      );
      expect(done.body).toMatchObject({ canDare: false });
      expectCode(await start(pro, 'egypt'), 404, 'BOARD_OFF');
      expectCode(
        await as(pro).post('/boards/draw-and-guess/plays', { set: 'masri' }),
        404,
        'BOARD_OFF',
      );
      expectCode(
        await as(pro).post('/dares', {
          kind: 'board',
          playId: res.body.playId,
        }),
        400,
      );
    });

    it("are opened to the whole room by the host's plan", async () => {
      const words = new Set(drawWords('masri').flatMap((w) => [w.ar, w.en]));
      const [free, pro] = [await signUp(t), await withPlan()];
      const start = async (host: Actor, guest: Actor, opts: Json) => {
        const r = await room(host, [guest], {
          settings: { nextGameSet: 'masri' },
        });
        const ack = (await r.clients[0].emit('room:start', {
          roomId: r.roomId,
          modeId: 'draw-and-guess',
          ...opts,
        })) as Json;
        return { r, ack };
      };
      expect((await start(free, pro, {})).ack).toMatchObject({
        ok: false,
        error: { code: 'PREMIUM_REQUIRED' },
      });
      const { r, ack } = await start(pro, free, {});
      expect(ack).toMatchObject({ ok: true });
      const told = await Promise.race(
        r.clients.map((c) =>
          c.waitFor('match:draw_word', (p) => p.matchId === ack.matchId),
        ),
      );
      expect(words.has(told.word as string)).toBe(true);
      await r.clients[0].emit('match:end', { matchId: ack.matchId });
      const plain = await start(free, pro, { set: null });
      expect(plain.ack).toMatchObject({ ok: true });
      await plain.r.clients[0].emit('match:end', {
        matchId: plain.ack.matchId,
      });
    });
  });

  describe('the occasion kit', () => {
    const png = () =>
      sharp({
        create: {
          width: 900,
          height: 900,
          channels: 3,
          background: { r: 90, g: 40, b: 200 },
        },
      })
        .png()
        .toBuffer();
    const picture = async (who: Actor) => {
      const body = await png();
      const p = await as(who).post('/media/presign', {
        kind: 'IMAGE',
        mime: 'image/png',
        bytes: body.length,
      });
      expect(p.status).toBe(201);
      await t.http
        .put(new URL(p.body.uploadUrl as string).pathname)
        .set('content-type', 'image/png')
        .send(body);
      const id = p.body.assetId as string;
      await as(who).post(`/media/${id}/complete`, {});
      await until(
        async () => (await as(who).get(`/media/${id}`)).body as Json,
        (m) => m.status === 'READY',
      );
      return id;
    };
    /** A private pack whose one question shows a picture. */
    const pack = async (who: Actor, assetId: string) => {
      const draft = await as(who).post('/studio/quizzes', {
        title: 'عيد ميلاد منى',
        format: 'CLASSIC',
        lang: 'ar-EG',
        doc: {
          version: 1,
          format: 'CLASSIC',
          settings: { defaultInput: 'mcq', allowedInputs: ['mcq'] },
          items: ['i1', 'i2', 'i3'].map((id, n) => ({
            id,
            prompt: {
              kind: n ? 'text' : 'image',
              text: `سؤال ${n + 1}`,
              ...(!n && { mediaId: 'm1' }),
            },
            input: {
              kind: 'mcq',
              options: [
                { id: 'a', text: 'الأول' },
                { id: 'b', text: 'التاني' },
              ],
              correctOptionId: 'a',
            },
          })),
          media: [{ id: 'm1', assetId, kind: 'image' }],
        },
      });
      expect(draft.status).toBe(201);
      const id = draft.body.id as string;
      const pub = await as(who).post(`/studio/quizzes/${id}/publish`, {
        visibility: 'private',
      });
      expect(pub.status).toBe(201);
      return id;
    };
    const dress = (who: Actor, id: string, more: Json = {}) =>
      as(who).put(`/occasions/${id}`, {
        occasion: 'birthday',
        name: '  منى  ',
        ...more,
      });
    const grant = async (who: Actor) =>
      expect(
        (await as(admin).post(`/admin/billing/users/${who.id}/grant-kit`, {}))
          .status,
      ).toBe(201);
    const mine = async (who: Actor) =>
      (await as(who).get('/occasions/mine')).body as Json;
    const webhook = (event: Json) =>
      client(t)
        .post('/subscription/webhook/revenuecat')
        .set('Authorization', RC_SECRET)
        .send({ event });

    it('is not there while its switch is off', async () => {
      const who = await signUp(t);
      await grant(who);
      await setFlags(t, admin, { [OCCASION_FLAG]: false });
      expect(await mine(who)).toEqual({ available: 0, packs: [] });
      expect((await as().get('/subscription/plans')).body.kits).toEqual([]);
      await setFlags(t, admin, { [OCCASION_FLAG]: true });
      expect((await mine(who)).available).toBe(1);
      expect((await as().get('/subscription/plans')).body.kits).toMatchObject([
        {
          slug: 'occasion-kit',
          store: {
            ios: { oneTime: 'occasion_kit' },
            android: { oneTime: 'g_occasion_kit' },
          },
        },
      ]);
    });

    it('dresses one pack of its player, privately, and its room', async () => {
      const [host, friend, stranger] = await Promise.all([
        signUp(t),
        signUp(t),
        signUp(t),
      ]);
      const inside = await picture(host);
      const face = await picture(host);
      const id = await pack(host, inside);

      expectCode(await dress(host, id), 403, 'OCCASION_KIT_NEEDED');
      await grant(host);
      expectCode(await dress(stranger, id), 404, 'QUIZ_NOT_FOUND');
      expectCode(await dress(host, id, { name: '   ' }), 400, 'BAD_REQUEST');
      expectCode(
        await dress(host, id, { photoId: await picture(friend) }),
        403,
        'NOT_MEDIA_OWNER',
      );
      expect((await mine(host)).available).toBe(1);

      const dressed = await dress(host, id, { photoId: face });
      expect(dressed.status).toBe(200);
      expect(dressed.body).toEqual({
        quizId: id,
        occasion: 'birthday',
        name: 'منى',
        photoUrl: expect.any(String),
      });
      expect(await mine(host)).toMatchObject({
        available: 0,
        packs: [{ quizId: id, name: 'منى' }],
      });
      // A change later is free.
      const again = await dress(host, id, { occasion: 'graduation' });
      expect(again.body).toMatchObject({
        occasion: 'graduation',
        photoUrl: expect.any(String),
      });

      // No open route shows its pictures, and it never goes public.
      for (const asset of [inside, face]) {
        for (const size of ['avatar', 'cover'])
          expect((await as().get(`/media/${asset}/${size}`)).status).toBe(404);
        expectCode(
          await as(stranger).get(`/media/${asset}`),
          404,
          'MEDIA_NOT_FOUND',
        );
        expect((await as(host).get(`/media/${asset}`)).status).toBe(200);
      }
      expectCode(
        await as(host).post(`/studio/quizzes/${id}/visibility`, {
          visibility: 'public',
        }),
        403,
        'OCCASION_PRIVATE_ONLY',
      );

      // Whoever is in the room sees whose day it is; whoever is not, does not.
      const r = await room(host, [friend]);
      const changed = r.clients[1].waitFor('room:settings_changed');
      const patched = await r.clients[0].emit('room:settings', {
        roomId: r.roomId,
        patch: { nextQuizId: id },
      });
      expect(patched).toMatchObject({ ok: true });
      expect((await changed).occasion).toMatchObject({
        name: 'منى',
        occasion: 'graduation',
      });
      const shown = await stateOf(friend, r.roomId);
      expect(shown.occasion.name).toBe('منى');
      const photo = await t.http.get(
        new URL(shown.occasion.photoUrl as string).pathname +
          new URL(shown.occasion.photoUrl as string).search,
      );
      expect(photo.status).toBe(200);
      const out = await as(stranger).get(`/rooms/${r.roomId}`);
      expect(JSON.stringify(out.body)).not.toContain('منى');

      // The pack goes, and its pictures with it.
      expect((await as(host).delete(`/studio/quizzes/${id}`)).status).toBe(200);
      expect(
        await t.prisma.mediaAsset.count({
          where: { id: { in: [inside, face] } },
        }),
      ).toBe(0);
      expect((await mine(host)).packs).toEqual([]);
    });

    it('is given once for one purchase, and taken back by a refund', async () => {
      const who = await signUp(t);
      const order = `tx-kit-${who.id}`;
      const bought = {
        type: 'NON_RENEWING_PURCHASE',
        app_user_id: who.id,
        product_id: 'occasion_kit',
        transaction_id: order,
      };
      await webhook({ ...bought, id: `a-${order}` });
      await webhook({ ...bought, id: `b-${order}` });
      expect((await mine(who)).available).toBe(1);

      const id = await pack(who, await picture(who));
      expect((await dress(who, id)).status).toBe(200);
      const refund = await webhook({
        ...bought,
        id: `c-${order}`,
        type: 'CANCELLATION',
        cancel_reason: 'CUSTOMER_SUPPORT',
      });
      expect(refund.status).toBe(200);
      expect(await mine(who)).toEqual({ available: 0, packs: [] });
      expectCode(await dress(who, id), 403, 'OCCASION_KIT_NEEDED');
      // Another kit dresses the same pack again.
      await grant(who);
      expect((await dress(who, id)).status).toBe(200);
    });

    it('two packs at once never share one kit, and only admins give them', async () => {
      const who = await signUp(t);
      expectCode(
        await as(who).post(`/admin/billing/users/${who.id}/grant-kit`, {}),
        403,
        'ADMIN_REQUIRED',
      );
      await grant(who);
      const [a, b] = [
        await pack(who, await picture(who)),
        await pack(who, await picture(who)),
      ];
      const both = await Promise.all([dress(who, a), dress(who, b)]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 403]);
      expect(await mine(who)).toMatchObject({ available: 0 });
      expect((await mine(who)).packs).toHaveLength(1);
    });
  });
});
