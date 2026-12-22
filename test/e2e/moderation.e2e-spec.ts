import { randomUUID } from 'crypto';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import {
  Actor,
  asAdmin,
  client,
  login,
  PASSWORD,
  register,
  signUp,
} from '../kit/actors';
import { connect, connectRejected, GameClient } from '../kit/socket';
import { openRoom, quiesce, sleep } from '../kit/live';
import { fakeArchitecto, FakeArchitecto } from '../kit/staff';

export const COVERS = [
  'GET /admin/moderation/banned',
  'GET /admin/moderation/warned',
  'GET /admin/moderation/users/{id}',
  'POST /admin/moderation/users/{id}/warnings',
  'POST /admin/moderation/users/{id}/ban',
  'POST /admin/moderation/users/{id}/unban',
  'GET /me/warnings',
  'POST /me/warnings/{id}/ack',
];

describe('moderation: warnings, bans, super admins (e2e)', () => {
  let t: TestApp;
  let architecto: FakeArchitecto;
  let admin: Actor;
  let mod: Actor;
  const subject = `arch-${randomUUID()}`;
  const open: GameClient[] = [];

  const staff = async () =>
    client(t, { accessToken: await architecto.token(subject) });
  const conn = async (a: Actor) => {
    const c = await connect(t, a.accessToken);
    open.push(c);
    return c;
  };

  beforeAll(async () => {
    architecto = await fakeArchitecto();
    t = await createTestApp({ overrides: architecto.overrides });
    await resetThrottles(t);
    admin = await asAdmin(t);
    mod = await signUp(t, { name: 'Moderator' });
    const made = await (
      await staff()
    ).patch(`/admin/users/${mod.id}`, { isSuperAdmin: true });
    if (made.status !== 200)
      throw new Error(
        `super admin ${made.status}: ${JSON.stringify(made.body)}`,
      );
  });
  beforeEach(() => resetThrottles(t));
  afterAll(async () => {
    await quiesce(t, open);
    await t.prisma.user.deleteMany({
      where: { staffIdentity: { subject } },
    });
    await t.close();
  });

  describe('super admins', () => {
    it('are made only from the admin pages, and audited', async () => {
      const target = await signUp(t);
      const byApp = await client(t, admin).patch(`/admin/users/${target.id}`, {
        isSuperAdmin: true,
      });
      expect(byApp.status).toBe(403);
      expect(byApp.body.code).toBe('STAFF_TOKEN_REQUIRED');

      const byStaff = await (
        await staff()
      ).patch(`/admin/users/${target.id}`, { isSuperAdmin: true });
      expect(byStaff.status).toBe(200);
      expect(byStaff.body.isSuperAdmin).toBe(true);
      const me = await client(t, target).get('/auth/me');
      expect(me.body.isSuperAdmin).toBe(true);
      const shown = await client(t, admin).get(`/admin/users/${target.id}`);
      expect(shown.body).toMatchObject({ isSuperAdmin: true, warningCount: 0 });
      expect(
        await t.prisma.auditLog.count({
          where: { action: 'admin.set_super_admin', resourceId: target.id },
        }),
      ).toBe(1);
    });

    it('a player is no super admin', async () => {
      const player = await signUp(t);
      expect((await client(t, player).get('/auth/me')).body.isSuperAdmin).toBe(
        false,
      );
    });

    it.each([
      ['a player', () => signUp(t), 403],
      ['an app admin who is no super admin', () => Promise.resolve(admin), 403],
    ])('the moderator routes refuse %s', async (_who, who, status) => {
      const res = await client(t, await who()).get('/admin/moderation/banned');
      expect(res.status).toBe(status);
      expect(res.body.code).toBe('SUPER_ADMIN_REQUIRED');
    });

    it('open to a super admin and to an Architecto admin', async () => {
      expect(
        (await client(t, mod).get('/admin/moderation/banned')).status,
      ).toBe(200);
      expect(
        (await (await staff()).get('/admin/moderation/warned')).status,
      ).toBe(200);
      expect((await client(t).get('/admin/moderation/banned')).status).toBe(
        401,
      );
    });
  });

  describe('warnings', () => {
    it('reach a player at once, wait for an ack, and are listed', async () => {
      const player = await signUp(t);
      const socket = await conn(player);
      const res = await client(t, mod).post(
        `/admin/moderation/users/${player.id}/warnings`,
        { reason: 'Mind your language in rooms' },
      );
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        warning: {
          id: expect.any(String),
          reason: 'Mind your language in rooms',
        },
        warningCount: 1,
      });
      const live = await socket.waitFor('moderation:warning');
      expect(live).toMatchObject({
        warning: {
          id: res.body.warning.id,
          reason: 'Mind your language in rooms',
        },
        warningCount: 1,
      });

      const mine = await client(t, player).get('/me/warnings');
      expect(mine.status).toBe(200);
      expect(mine.body).toEqual({
        items: [
          {
            id: res.body.warning.id,
            reason: 'Mind your language in rooms',
            createdAt: expect.any(String),
          },
        ],
        warningCount: 1,
      });
      const ack = await client(t, player).post(
        `/me/warnings/${res.body.warning.id}/ack`,
      );
      expect(ack.status).toBe(200);
      expect(ack.body).toEqual({
        id: res.body.warning.id,
        acknowledgedAt: expect.any(String),
      });
      const after = await client(t, player).get('/me/warnings');
      expect(after.body).toEqual({ items: [], warningCount: 1 });

      const someoneElse = await signUp(t);
      const notTheirs = await client(t, someoneElse).post(
        `/me/warnings/${res.body.warning.id}/ack`,
      );
      expect(notTheirs.status).toBe(404);
      expect(notTheirs.body.code).toBe('WARNING_NOT_FOUND');

      const card = await client(t, mod).get(
        `/admin/moderation/users/${player.id}`,
      );
      expect(card.status).toBe(200);
      expect(card.body).toMatchObject({
        id: player.id,
        isBanned: false,
        warningCount: 1,
        warnings: [
          {
            reason: 'Mind your language in rooms',
            acknowledgedAt: expect.any(String),
            issuedBy: { id: mod.id, name: 'Moderator' },
          },
        ],
      });

      const warned = await client(t, mod).get(
        `/admin/moderation/warned?search=${encodeURIComponent(player.email)}`,
      );
      expect(warned.body.items).toEqual([
        expect.objectContaining({
          id: player.id,
          warningCount: 1,
          isBanned: false,
          lastWarnedAt: expect.any(String),
        }),
      ]);
      expect(warned.body).toMatchObject({
        total: 1,
        page: 0,
        pageSize: 30,
        nextCursor: null,
      });
      expect(
        await t.prisma.auditLog.count({
          where: { action: 'moderation.warn', resourceId: player.id },
        }),
      ).toBe(1);
    });

    it('an offline player reads it on opening the app', async () => {
      const player = await signUp(t);
      await client(t, mod).post(
        `/admin/moderation/users/${player.id}/warnings`,
        {
          reason: 'No spam in rooms please',
        },
      );
      const mine = await client(t, player).get('/me/warnings');
      expect(mine.body.items).toHaveLength(1);
    });

    it('the reason keeps to the content rules, and the body is checked', async () => {
      const player = await signUp(t);
      const bad = await client(t, mod).post(
        `/admin/moderation/users/${player.id}/warnings`,
        { reason: 'Israel' },
      );
      expect(bad.status).toBe(400);
      expect(bad.body.code).toBe('CONTENT_POLICY');
      const empty = await client(t, mod).post(
        `/admin/moderation/users/${player.id}/warnings`,
        { reason: '' },
      );
      expect(empty.status).toBe(400);
    });

    it('never warns or bans an admin, a super admin or themselves', async () => {
      for (const id of [admin.id, mod.id]) {
        const res = await client(t, mod).post(
          `/admin/moderation/users/${id}/ban`,
          { reason: 'testing protection' },
        );
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('MODERATION_PROTECTED');
      }
      const unknown = await client(t, mod).post(
        `/admin/moderation/users/${randomUUID()}/warnings`,
        { reason: 'nobody home' },
      );
      expect(unknown.status).toBe(404);
    });

    it('lets an Architecto admin ban a super admin, as the admin pages may', async () => {
      const other = await signUp(t, { name: 'Other moderator' });
      const panel = await staff();
      await panel.patch(`/admin/users/${other.id}`, { isSuperAdmin: true });
      const byApp = await client(t, mod).post(
        `/admin/moderation/users/${other.id}/ban`,
        { reason: 'abused the watch' },
      );
      expect(byApp.status).toBe(403);
      expect(byApp.body.code).toBe('MODERATION_PROTECTED');
      const byPanel = await panel.post(
        `/admin/moderation/users/${other.id}/ban`,
        { reason: 'abused the watch' },
      );
      expect(byPanel.status).toBe(200);
      expect(byPanel.body).toMatchObject({
        isBanned: true,
        isSuperAdmin: true,
      });
      const lifted = await panel.post(
        `/admin/moderation/users/${other.id}/unban`,
      );
      expect(lifted.body.isBanned).toBe(false);
    });
  });

  describe('bans', () => {
    it('sign the player out of everything, at once', async () => {
      const host = await signUp(t);
      const player = await signUp(t);
      const r = await openRoom(t, host, [player]);
      open.push(...r.clients);
      const [hostSocket, playerSocket] = r.clients;
      const disconnected = new Promise<string>((resolve) =>
        playerSocket.socket.on('disconnect', resolve),
      );

      const res = await client(t, mod).post(
        `/admin/moderation/users/${player.id}/ban`,
        { reason: 'Abuse in a room', roomId: r.roomId },
      );
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        id: player.id,
        isBanned: true,
        banReason: 'Abuse in a room',
        bannedBy: { id: mod.id, name: 'Moderator' },
      });

      expect(await playerSocket.waitFor('account:suspended')).toMatchObject({
        reason: 'Abuse in a room',
      });
      await expect(disconnected).resolves.toEqual(expect.any(String));
      expect(
        await hostSocket.waitFor(
          'room:player_left',
          (p) => p.userId === player.id,
        ),
      ).toMatchObject({ kicked: true });
      expect(
        await t.prisma.roomMember.count({
          where: { roomId: r.roomId, userId: player.id, leftAt: null },
        }),
      ).toBe(0);

      const rest = await client(t, player).get('/auth/me');
      expect(rest.status).toBe(403);
      expect(rest.body.code).toBe('ACCOUNT_SUSPENDED_REASON');
      const refresh = await client(t).post('/auth/refresh', {
        refreshToken: player.refreshToken,
      });
      expect(refresh.status).toBe(403);
      expect(refresh.body.code).toBe('ACCOUNT_SUSPENDED_REASON');
      const again = await client(t).post('/auth/login', {
        email: player.email,
        password: PASSWORD,
      });
      expect(again.status).toBe(403);
      expect(again.body.code).toBe('ACCOUNT_SUSPENDED_REASON');

      const sock = await connectRejected(t, player.accessToken);
      expect(sock.event).toBe('error');
      expect(sock.payload).toMatchObject({
        code: 'ACCOUNT_SUSPENDED_REASON',
        reason: 'banned',
        banReason: 'Abuse in a room',
      });

      const banned = await client(t, mod).get(
        `/admin/moderation/banned?search=${encodeURIComponent(player.email)}`,
      );
      expect(banned.body.items).toEqual([
        expect.objectContaining({
          id: player.id,
          banReason: 'Abuse in a room',
          bannedBy: { id: mod.id, name: 'Moderator' },
          warningCount: 0,
        }),
      ]);
      expect(banned.body).toMatchObject({
        total: 1,
        page: 0,
        pageSize: 30,
        nextCursor: null,
      });
      const afterCursor = await client(t, mod).get(
        `/admin/moderation/banned?search=${encodeURIComponent(player.email)}&cursor=${player.id}`,
      );
      expect(afterCursor.status).toBe(200);
      expect(afterCursor.body.items).toEqual([]);
      const audit = await t.prisma.auditLog.findFirst({
        where: { action: 'moderation.ban', resourceId: player.id },
      });
      expect(audit?.metadata).toMatchObject({
        roomId: r.roomId,
        leftRooms: [r.roomId],
        identities: ['EMAIL'],
      });
    });

    it('keep the email from a new account, until the ban is lifted', async () => {
      const player = await signUp(t);
      await client(t, mod).post(`/admin/moderation/users/${player.id}/ban`, {
        reason: 'Repeated abuse',
      });
      // The account goes, the ban on its address stays.
      const del = await client(t, admin).delete(`/admin/users/${player.id}`, {
        reason: 'banned account',
      });
      expect(del.status).toBe(200);
      const again = await register(t, { email: player.email });
      expect(again.res.status).toBe(403);
      expect(again.res.body.code).toBe('ACCOUNT_SUSPENDED');
      expect(
        await t.prisma.user.count({ where: { email: player.email } }),
      ).toBe(0);
      await t.prisma.bannedIdentity.deleteMany({
        where: { userId: player.id },
      });
      const after = await register(t, { email: player.email });
      expect(after.res.status).toBe(201);
    });

    it('lifted: the player signs in again, old tokens stay dead', async () => {
      const player = await signUp(t);
      await client(t, mod).post(`/admin/moderation/users/${player.id}/ban`, {
        reason: 'A mistake',
      });
      const res = await client(t, mod).post(
        `/admin/moderation/users/${player.id}/unban`,
      );
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        isBanned: false,
        banReason: null,
        bannedBy: null,
      });
      expect(
        await t.prisma.bannedIdentity.count({ where: { userId: player.id } }),
      ).toBe(0);
      // The ban signed every session out; a new one works.
      await sleep(1100);
      const old = await client(t, player).get('/auth/me');
      expect(old.status).toBe(401);
      const fresh = await login(t, player.email);
      expect((await client(t, fresh).get('/auth/me')).status).toBe(200);
      expect(
        await t.prisma.auditLog.count({
          where: { action: 'moderation.unban', resourceId: player.id },
        }),
      ).toBe(1);
    });

    it('the admin pages and a report ban the same way', async () => {
      const player = await signUp(t);
      const socket = await conn(player);
      const viaPanel = await client(t, admin).patch(
        `/admin/users/${player.id}`,
        { isBanned: true, banReason: 'From the panel' },
      );
      expect(viaPanel.status).toBe(200);
      await socket.waitFor('account:suspended');
      expect(
        await t.prisma.bannedIdentity.count({ where: { userId: player.id } }),
      ).toBe(1);
      await client(t, admin).patch(`/admin/users/${player.id}`, {
        isBanned: false,
      });

      const reporter = await signUp(t);
      const rep = await client(t, reporter).post('/reports', {
        targetType: 'USER',
        targetId: player.id,
        reason: 'harassment',
      });
      expect(rep.status).toBe(201);
      const resolved = await client(t, admin).post(
        `/admin/curation/reports/${rep.body.id}/resolve`,
        { action: 'warn_user', note: 'Be kind to other players' },
      );
      expect(resolved.status).toBe(201);
      // A token's iat is in whole seconds; the ban's sign-out mark is not.
      await sleep(1100);
      const fresh = await login(t, player.email);
      const mine = await client(t, fresh).get('/me/warnings');
      expect(mine.body.items).toEqual([
        expect.objectContaining({ reason: 'Be kind to other players' }),
      ]);
    });
  });
});
