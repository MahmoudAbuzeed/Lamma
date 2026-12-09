import { randomBytes, randomUUID } from 'crypto';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, client, guest, signUp } from '../kit/actors';
import { connect, GameClient } from '../kit/socket';

export const COVERS = [
  'DELETE /social/block/{userId}',
  'DELETE /social/friends/{userId}',
  'GET /social/blocked',
  'GET /social/friends',
  'GET /social/presence',
  'GET /social/requests',
  'GET /social/users',
  'POST /social/block/{userId}',
  'POST /social/invite-link',
  'POST /social/invite-link/{code}/accept',
  'POST /social/requests',
  'POST /social/requests/{id}/accept',
  'POST /social/requests/{id}/decline',
];

describe('social (e2e)', () => {
  let t: TestApp;
  const sockets: GameClient[] = [];
  const online: string[] = [];

  beforeAll(async () => {
    t = await createTestApp();
    await resetThrottles(t);
  });
  afterAll(async () => {
    sockets.forEach((s) => s.close());
    // Let the gateway finish its disconnect handlers before Redis goes away.
    for (const id of online)
      while (await t.redis.client.exists(`presence:${id}`))
        await new Promise((r) => setTimeout(r, 20));
    await t.close();
  });

  const users = (n: number) =>
    Promise.all(Array.from({ length: n }, () => signUp(t)));
  const live = async (a: Actor) => {
    const s = await connect(t, a.accessToken);
    sockets.push(s);
    online.push(a.id);
    return s;
  };
  const sendRequest = (from: Actor, to: Actor) =>
    client(t, from).post('/social/requests', { userId: to.id });
  const befriend = async (a: Actor, b: Actor) => {
    const req = await sendRequest(a, b);
    expect(req.body.status).toBe('PENDING');
    const id = (await client(t, b).get('/social/requests')).body.incoming.find(
      (r: any) => r.from.id === a.id,
    ).id;
    const acc = await client(t, b).post(`/social/requests/${id}/accept`);
    expect(acc.body.status).toBe('ACCEPTED');
  };
  const friendIds = async (a: Actor) =>
    (await client(t, a).get('/social/friends')).body.map((f: any) => f.id);

  describe('auth', () => {
    it.each([
      ['get', '/social/friends'],
      ['get', '/social/blocked'],
      ['get', '/social/requests'],
      ['post', '/social/requests'],
      ['post', `/social/requests/${randomUUID()}/accept`],
      ['post', `/social/requests/${randomUUID()}/decline`],
      ['delete', `/social/friends/${randomUUID()}`],
      ['post', `/social/block/${randomUUID()}`],
      ['delete', `/social/block/${randomUUID()}`],
      ['get', '/social/users?q=abc'],
      ['get', '/social/presence?ids=x'],
      ['post', '/social/invite-link'],
      ['post', '/social/invite-link/ABCDEFGH/accept'],
    ])('%s %s is 401 without a token', async (method, path) => {
      const res = await (client(t) as any)[method](path);
      expect(res.status).toBe(401);
      expect(res.body.code).toBe('UNAUTHORIZED');
    });
  });

  describe('friend requests', () => {
    it('sends a request by id, notifies over the socket, and lists it both ways', async () => {
      const [a, b] = await users(2);
      const sb = await live(b);
      const res = await sendRequest(a, b);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        status: 'PENDING',
        friend: { id: b.id, name: b.name },
      });
      expect(res.body.friend).not.toHaveProperty('email');
      const ev = await sb.waitFor('social:friend_request');
      expect(ev.from).toEqual({ id: a.id, name: a.name });
      const notify = await sb.waitFor(
        'notify',
        (p) => p.kind === 'friend_request',
      );
      expect(notify.title).toEqual(expect.any(String));

      const inc = await client(t, b).get('/social/requests');
      expect(inc.status).toBe(200);
      expect(inc.body.incoming).toEqual([
        {
          id: expect.any(String),
          from: expect.objectContaining({ id: a.id }),
          createdAt: expect.any(String),
        },
      ]);
      expect(inc.body.outgoing).toEqual([]);
      const out = await client(t, a).get('/social/requests');
      expect(out.body.outgoing[0].to.id).toBe(b.id);
    });

    it('sends a request by username', async () => {
      const [a, b] = await users(2);
      const username = `u_${randomBytes(4).toString('hex')}`;
      const patched = await client(t, b).patch('/auth/me', { username });
      expect(patched.status).toBe(200);
      const res = await client(t, a).post('/social/requests', { username });
      expect(res.status).toBe(201);
      expect(res.body.friend).toMatchObject({ id: b.id, username });
    });

    it('is idempotent while pending', async () => {
      const [a, b] = await users(2);
      await sendRequest(a, b);
      const again = await sendRequest(a, b);
      expect(again.body.status).toBe('PENDING');
      expect(
        (await client(t, b).get('/social/requests')).body.incoming,
      ).toHaveLength(1);
    });

    it('auto-accepts when the other side already asked', async () => {
      const [a, b] = await users(2);
      const sa = await live(a);
      await sendRequest(a, b);
      const res = await sendRequest(b, a);
      expect(res.body).toMatchObject({
        status: 'ACCEPTED',
        friend: { id: a.id },
      });
      await sa.waitFor('social:friend_accepted', (p) => p.friend.id === b.id);
      expect(await friendIds(a)).toEqual([b.id]);
    });

    it('answers ACCEPTED for existing friends', async () => {
      const [a, b] = await users(2);
      await befriend(a, b);
      expect((await sendRequest(a, b)).body.status).toBe('ACCEPTED');
    });

    it('is 404 for an unknown user and 400 for yourself', async () => {
      const [a] = await users(1);
      const unknown = await client(t, a).post('/social/requests', {
        userId: randomUUID(),
      });
      expect(unknown.status).toBe(404);
      expect(unknown.body.code).toBe('USER_NOT_FOUND');
      const none = await client(t, a).post('/social/requests', {});
      expect(none.status).toBe(404);
      const self = await sendRequest(a, a);
      expect(self.status).toBe(400);
      expect(self.body.code).toBe('CANNOT_FRIEND_SELF');
    });

    it('is 403 for a guest', async () => {
      const [b] = await users(1);
      const g = await guest(t);
      const res = await sendRequest(g, b);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('GUEST_RESTRICTED');
    });

    it.each([
      ['an unknown field', { userId: randomUUID(), note: 'hi' }],
      ['a non-uuid id', { userId: 'abc' }],
      ['a malformed username', { username: 'A B' }],
    ])('is 400 for %s', async (_label, body) => {
      const [a] = await users(1);
      const res = await client(t, a).post('/social/requests', body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION');
    });
  });

  describe('accept and decline', () => {
    it('accept befriends both sides and tells the requester', async () => {
      const [a, b] = await users(2);
      const sa = await live(a);
      await sendRequest(a, b);
      const id = (await client(t, b).get('/social/requests')).body.incoming[0]
        .id;
      const res = await client(t, b).post(`/social/requests/${id}/accept`);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        status: 'ACCEPTED',
        friend: { id: a.id },
      });
      await sa.waitFor('social:friend_accepted', (p) => p.friend.id === b.id);
      expect(await friendIds(a)).toEqual([b.id]);
      expect(await friendIds(b)).toEqual([a.id]);
      const again = await client(t, b).post(`/social/requests/${id}/accept`);
      expect(again.body.status).toBe('ACCEPTED');
    });

    it('only the addressee can accept or decline', async () => {
      const [a, b, c] = await users(3);
      await sendRequest(a, b);
      const id = (await client(t, b).get('/social/requests')).body.incoming[0]
        .id;
      for (const who of [a, c]) {
        const acc = await client(t, who).post(`/social/requests/${id}/accept`);
        expect(acc.status).toBe(404);
        expect(acc.body.code).toBe('FRIEND_REQUEST_NOT_FOUND');
        const dec = await client(t, who).post(`/social/requests/${id}/decline`);
        expect(dec.status).toBe(404);
      }
    });

    it.each(['accept', 'decline'])(
      '%s is 404 for an unknown id',
      async (action) => {
        const [a] = await users(1);
        const res = await client(t, a).post(
          `/social/requests/${randomUUID()}/${action}`,
        );
        expect(res.status).toBe(404);
        expect(res.body.code).toBe('FRIEND_REQUEST_NOT_FOUND');
      },
    );

    it('decline removes the request', async () => {
      const [a, b] = await users(2);
      await sendRequest(a, b);
      const id = (await client(t, b).get('/social/requests')).body.incoming[0]
        .id;
      const res = await client(t, b).post(`/social/requests/${id}/decline`);
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ declined: true });
      expect(
        (await client(t, a).get('/social/requests')).body.outgoing,
      ).toEqual([]);
      expect((await sendRequest(a, b)).body.status).toBe('PENDING');
    });
  });

  describe('friends and presence', () => {
    it('lists friends online first with presence', async () => {
      const [me, offline, online] = await users(3);
      await befriend(me, offline);
      await befriend(me, online);
      await live(online);
      const res = await client(t, me).get('/social/friends');
      expect(res.status).toBe(200);
      expect(res.body.map((f: any) => f.id)).toEqual([online.id, offline.id]);
      expect(res.body[0].presence.status).not.toBe('offline');
      expect(res.body[1].presence).toEqual({ status: 'offline', at: 0 });
      expect(res.body[0]).not.toHaveProperty('email');
    });

    it('GET /social/friends?q= filters by name or @username', async () => {
      const me = await signUp(t);
      const zaina = await signUp(t, { name: 'Zaina Farouk' });
      const omar = await signUp(t, { name: 'Omar Nabil' });
      await befriend(me, zaina);
      await befriend(omar, me);
      const hit = await client(t, me).get('/social/friends?q=zai');
      expect(hit.status).toBe(200);
      expect(hit.body.map((f: any) => f.id)).toEqual([zaina.id]);
      const byLastName = await client(t, me).get('/social/friends?q=NABIL');
      expect(byLastName.body.map((f: any) => f.id)).toEqual([omar.id]);
      expect(
        (await client(t, me).get('/social/friends?q=nobody-zz')).body,
      ).toEqual([]);
      expect((await client(t, me).get('/social/friends?q=')).body).toHaveLength(
        2,
      );
    });

    it('GET /social/presence reports each id', async () => {
      const [me, on, off] = await users(3);
      await live(on);
      const res = await client(t, me).get(
        `/social/presence?ids=${on.id},${off.id},,`,
      );
      expect(res.status).toBe(200);
      expect(Object.keys(res.body).sort()).toEqual([on.id, off.id].sort());
      expect(res.body[on.id]).toMatchObject({
        status: expect.any(String),
        at: expect.any(Number),
      });
      expect(res.body[on.id].status).not.toBe('offline');
      expect(res.body[off.id].status).toBe('offline');
      const empty = await client(t, me).get('/social/presence');
      expect(empty.body).toEqual({});
    });

    it('DELETE /social/friends/{userId} unfriends both sides', async () => {
      const [a, b] = await users(2);
      await befriend(a, b);
      const res = await client(t, a).delete(`/social/friends/${b.id}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ removed: true });
      expect(await friendIds(a)).toEqual([]);
      expect(await friendIds(b)).toEqual([]);
      const unknown = await client(t, a).delete(
        `/social/friends/${randomUUID()}`,
      );
      expect(unknown.body).toEqual({ removed: true });
    });
  });

  describe('block', () => {
    it('blocks either direction of requests and drops the friendship', async () => {
      const [a, b] = await users(2);
      await befriend(a, b);
      const res = await client(t, a).post(`/social/block/${b.id}`);
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ blocked: true });
      expect(await friendIds(a)).toEqual([]);
      for (const [from, to] of [
        [b, a],
        [a, b],
      ]) {
        const req = await sendRequest(from, to);
        expect(req.status).toBe(403);
        expect(req.body.code).toBe('USER_BLOCKED');
      }
    });

    it('unblock lets requests through again, only for the blocker', async () => {
      const [a, b] = await users(2);
      await client(t, a).post(`/social/block/${b.id}`);
      const notMine = await client(t, b).delete(`/social/block/${a.id}`);
      expect(notMine.body).toEqual({ blocked: false });
      expect((await sendRequest(b, a)).status).toBe(403);
      const res = await client(t, a).delete(`/social/block/${b.id}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ blocked: false });
      expect((await sendRequest(b, a)).body.status).toBe('PENDING');
    });

    it('lists the people I blocked, newest first, and only mine', async () => {
      const [a, b, c] = await users(3);
      expect((await client(t, a).get('/social/blocked')).body).toEqual([]);
      await client(t, a).post(`/social/block/${b.id}`);
      await client(t, a).post(`/social/block/${c.id}`);
      const res = await client(t, a).get('/social/blocked');
      expect(res.status).toBe(200);
      expect(res.body.map((u: any) => u.id)).toEqual([c.id, b.id]);
      expect(res.body[0]).toMatchObject({ id: c.id, name: expect.any(String) });
      expect((await client(t, b).get('/social/blocked')).body).toEqual([]);

      await client(t, a).delete(`/social/block/${c.id}`);
      expect(
        (await client(t, a).get('/social/blocked')).body.map((u: any) => u.id),
      ).toEqual([b.id]);
    });

    it('refuses blocking yourself', async () => {
      const [a] = await users(1);
      const res = await client(t, a).post(`/social/block/${a.id}`);
      expect(res.status).toBe(400);
    });
  });

  describe('GET /social/users', () => {
    it('finds users by name or @username, never yourself or guests', async () => {
      const tag = randomBytes(4).toString('hex');
      const [me, other] = await Promise.all([
        signUp(t, { name: `Finder ${tag}` }),
        signUp(t, { name: `Findme ${tag}` }),
      ]);
      await guest(t, { name: `Guest ${tag}` });
      const res = await client(t, me).get(`/social/users?q=${tag}`);
      expect(res.status).toBe(200);
      expect(res.body.map((u: any) => u.id)).toEqual([other.id]);
      expect(res.body[0]).not.toHaveProperty('email');

      const username = `s_${tag}`;
      await client(t, other).patch('/auth/me', { username });
      const byHandle = await client(t, me).get(
        `/social/users?q=${encodeURIComponent(`@${username.toUpperCase()}`)}`,
      );
      expect(byHandle.body.map((u: any) => u.id)).toEqual([other.id]);
    });

    it('returns nothing for a one-letter query', async () => {
      const [me] = await users(1);
      const res = await client(t, me).get('/social/users?q=a');
      expect(res.status).toBe(200);
      expect(res.body).toEqual([]);
    });

    it.each([
      ['a missing q', ''],
      ['an over-long q', `?q=${'x'.repeat(41)}`],
      ['an unknown parameter', '?q=abc&limit=5'],
    ])('is 400 for %s', async (_label, qs) => {
      const [me] = await users(1);
      const res = await client(t, me).get(`/social/users${qs}`);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION');
    });
  });

  describe('invite links', () => {
    const makeLink = async (from: Actor) => {
      const res = await client(t, from).post('/social/invite-link');
      expect(res.status).toBe(201);
      return res.body as {
        code: string;
        link: string;
        whatsapp: string;
        expiresAt: string;
      };
    };

    it('creates a shareable 7-day link', async () => {
      const [a] = await users(1);
      const link = await makeLink(a);
      expect(link.code).toMatch(/^[A-Z0-9]{7}$/);
      expect(link.link.endsWith(`/f/${link.code}`)).toBe(true);
      expect(link.whatsapp).toBe(
        `https://wa.me/?text=${encodeURIComponent(link.link)}`,
      );
      const days = (Date.parse(link.expiresAt) - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(6.9);
      expect(days).toBeLessThanOrEqual(7);
    });

    it('accepting befriends the inviter, case-insensitively, and tells them', async () => {
      const [a, b] = await users(2);
      const sa = await live(a);
      const { code } = await makeLink(a);
      const res = await client(t, b).post(
        `/social/invite-link/${code.toLowerCase()}/accept`,
      );
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        status: 'ACCEPTED',
        friend: { id: a.id },
      });
      await sa.waitFor('social:friend_accepted', (p) => p.friend.id === b.id);
      expect(await friendIds(a)).toEqual([b.id]);
      const invite = await t.prisma.invite.findUniqueOrThrow({
        where: { code },
      });
      expect(invite.uses).toBe(1);
      expect(invite.consumedAt).not.toBeNull();
    });

    it('upgrades a pending request', async () => {
      const [a, b] = await users(2);
      await sendRequest(b, a);
      const { code } = await makeLink(a);
      await client(t, b).post(`/social/invite-link/${code}/accept`);
      expect(await friendIds(b)).toEqual([a.id]);
      expect(
        (await client(t, a).get('/social/requests')).body.incoming,
      ).toEqual([]);
    });

    it('refuses your own link', async () => {
      const [a] = await users(1);
      const { code } = await makeLink(a);
      const res = await client(t, a).post(`/social/invite-link/${code}/accept`);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('OWN_INVITE_LINK');
    });

    it('is 404 for an unknown, expired or used-up code', async () => {
      const [a, b] = await users(2);
      const unknown = await client(t, b).post(
        '/social/invite-link/ZZZZZZZZ/accept',
      );
      expect(unknown.status).toBe(404);
      expect(unknown.body.code).toBe('INVITE_EXPIRED');

      const expired = await makeLink(a);
      await t.prisma.invite.update({
        where: { code: expired.code },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      const r1 = await client(t, b).post(
        `/social/invite-link/${expired.code}/accept`,
      );
      expect(r1.status).toBe(404);

      const used = await makeLink(a);
      await t.prisma.invite.update({
        where: { code: used.code },
        data: { uses: 100 },
      });
      const r2 = await client(t, b).post(
        `/social/invite-link/${used.code}/accept`,
      );
      expect(r2.status).toBe(404);
      expect(await friendIds(b)).toEqual([]);
    });

    it('is 403 between blocked users and keeps the use', async () => {
      const [a, b] = await users(2);
      await client(t, a).post(`/social/block/${b.id}`);
      const { code } = await makeLink(a);
      const res = await client(t, b).post(`/social/invite-link/${code}/accept`);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('USER_BLOCKED');
      expect(
        (await t.prisma.invite.findUniqueOrThrow({ where: { code } })).uses,
      ).toBe(0);
    });

    it('refuses an invite addressed to someone else', async () => {
      const [a, b, c] = await users(3);
      const { code } = await makeLink(a);
      await t.prisma.invite.update({
        where: { code },
        data: { toUserId: c.id },
      });
      const res = await client(t, b).post(`/social/invite-link/${code}/accept`);
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('INVITE_EXPIRED');
      expect(await friendIds(a)).toEqual([]);
      const ok = await client(t, c).post(`/social/invite-link/${code}/accept`);
      expect(ok.status).toBe(201);
    });

    it('lets only one of two concurrent accepts take the last use', async () => {
      const [a, b, c] = await users(3);
      const { code } = await makeLink(a);
      await t.prisma.invite.update({ where: { code }, data: { maxUses: 1 } });
      const results = await Promise.all(
        [b, c].map((u) =>
          client(t, u).post(`/social/invite-link/${code}/accept`),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([201, 404]);
      expect(await friendIds(a)).toHaveLength(1);
      expect(
        (await t.prisma.invite.findUniqueOrThrow({ where: { code } })).uses,
      ).toBe(1);
    });

    it('survives a double-tapped accept', async () => {
      const [a, b] = await users(2);
      const { code } = await makeLink(a);
      const results = await Promise.all(
        [1, 2].map(() =>
          client(t, b).post(`/social/invite-link/${code}/accept`),
        ),
      );
      expect(results.map((r) => r.status)).toEqual([201, 201]);
      expect(await friendIds(a)).toEqual([b.id]);
    });
  });

  describe('room invites addressed to one user', () => {
    const roomWithInvite = async (host: Actor, toUserId?: string) => {
      const room = await client(t, host).post('/rooms', { title: 'Invites' });
      expect(room.status).toBe(201);
      const inv = await client(t, host).post(
        `/rooms/${room.body.room.id}/invites`,
        toUserId ? { toUserId } : {},
      );
      expect(inv.status).toBe(201);
      return { roomId: room.body.room.id as string, code: inv.body.code };
    };

    it('admits only the addressee', async () => {
      const [host, addressee, other] = await users(3);
      const { roomId, code } = await roomWithInvite(host, addressee.id);
      const so = await live(other);
      const denied = await so.emit('room:join', { roomId, inviteCode: code });
      expect(denied).toMatchObject({
        ok: false,
        error: { code: 'ROOM_PRIVATE' },
      });
      const sa = await live(addressee);
      const ok = await sa.emit('room:join', { roomId, inviteCode: code });
      expect(ok.ok).toBe(true);
    });

    it('lets only one concurrent join take the last use', async () => {
      const [host, b, c] = await users(3);
      const { roomId, code } = await roomWithInvite(host);
      await t.prisma.invite.update({ where: { code }, data: { maxUses: 1 } });
      const [sb, sc] = await Promise.all([live(b), live(c)]);
      const acks = await Promise.all(
        [sb, sc].map((s) => s.emit('room:join', { roomId, inviteCode: code })),
      );
      expect(acks.map((a) => a.ok).sort()).toEqual([false, true]);
      expect(
        (await t.prisma.invite.findUniqueOrThrow({ where: { code } })).uses,
      ).toBe(1);
    });
  });
});
