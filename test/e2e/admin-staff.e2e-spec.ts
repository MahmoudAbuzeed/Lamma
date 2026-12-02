import { randomUUID } from 'crypto';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, signUp } from '../kit/actors';
import { fakeArchitecto, FakeArchitecto } from '../kit/staff';

export const COVERS = ['GET /admin/me'];

describe('admin sign-in from Architecto (e2e)', () => {
  let t: TestApp;
  let architecto: FakeArchitecto;
  let admin: Actor;
  let user: Actor;
  const subject = `arch-${randomUUID()}`;

  beforeAll(async () => {
    architecto = await fakeArchitecto();
    t = await createTestApp({ overrides: architecto.overrides });
    await resetThrottles(t);
    admin = await asAdmin(t);
    user = await signUp(t, { name: 'Not Staff' });
  });
  afterAll(async () => {
    await t.prisma.user.deleteMany({
      where: { staffIdentity: { subject } },
    });
    await t.close();
  });

  const as = async (sub = subject, claims = {}, opts = {}) =>
    client(t, { accessToken: await architecto.token(sub, claims, opts) });

  it('makes an Architecto admin a Lamma admin, once', async () => {
    const first = await (await as()).get('/admin/me');
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      name: `Architecto ${subject}`,
      email: `${subject}@architecto.test`,
      source: 'architecto',
      houseUserId: expect.any(String),
      bridgeEnabled: true,
    });
    const again = await (await as()).get('/admin/me');
    expect(again.body.id).toBe(first.body.id);
    const rows = await t.prisma.staffIdentity.count({ where: { subject } });
    expect(rows).toBe(1);

    const staff = await t.prisma.user.findUniqueOrThrow({
      where: { id: first.body.id },
    });
    expect(staff).toMatchObject({
      isAdmin: true,
      isEmailVerified: true,
      signupSource: 'architecto_staff',
    });
    expect(staff.email).toMatch(/@staff\.invalid$/);
  });

  it('opens the existing admin routes and audits as the staff user', async () => {
    const c = await as();
    const me = await c.get('/admin/me');
    expect((await c.get('/admin/stats')).status).toBe(200);
    const flag = await c.put('/admin/feature-flags/gifting', {
      enabled: false,
    });
    expect(flag.status).toBe(200);
    const audit = await t.prisma.auditLog.findFirst({
      where: { userId: me.body.id, action: 'admin.set_flag' },
    });
    expect(audit).not.toBeNull();
  });

  it('cannot sign in to the app with the staff address', async () => {
    const me = await (await as()).get('/admin/me');
    const staff = await t.prisma.user.findUniqueOrThrow({
      where: { id: me.body.id },
    });
    const res = await client(t).post('/auth/login', {
      email: staff.email,
      password: 'Passw0rd!',
    });
    expect(res.status).toBe(401);
  });

  it('refuses a token for another audience, issuer or signer', async () => {
    for (const c of [
      await as(subject, {}, { aud: 'someone-else' }),
      await as(subject, {}, { iss: 'https://evil.test' }),
      await as(subject, {}, { key: architecto.strangerKey }),
      await as(subject, { typ: 'access' }),
    ]) {
      const res = await c.get('/admin/me');
      expect(res.status).toBe(401);
    }
  });

  it('is accepted on admin routes only', async () => {
    const res = await (await as()).get('/auth/me');
    expect(res.status).toBe(401);
  });

  it('stops when Lamma bans or demotes the staff user', async () => {
    const sub = `arch-${randomUUID()}`;
    const me = await (await as(sub)).get('/admin/me');
    await t.prisma.user.update({
      where: { id: me.body.id },
      data: { isAdmin: false },
    });
    expect((await (await as(sub)).get('/admin/me')).status).toBe(403);
    await t.prisma.user.update({
      where: { id: me.body.id },
      data: { isAdmin: true, isBanned: true },
    });
    expect((await (await as(sub)).get('/admin/me')).status).toBe(403);
    await t.prisma.user.delete({ where: { id: me.body.id } });
  });

  it('still lets a Lamma admin account in, and keeps players out', async () => {
    const mine = await client(t, admin).get('/admin/me');
    expect(mine.status).toBe(200);
    expect(mine.body).toMatchObject({ source: 'lamma', bridgeEnabled: true });
    expect((await client(t, user).get('/admin/me')).status).toBe(403);
    expect((await client(t).get('/admin/me')).status).toBe(401);
  });
});
