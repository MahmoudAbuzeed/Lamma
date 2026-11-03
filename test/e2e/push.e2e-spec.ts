import { randomBytes } from 'crypto';
import { createTestApp, TestApp } from '../kit/app';
import { Actor, client, signUp } from '../kit/actors';

export const COVERS = ['POST /push/devices', 'DELETE /push/devices/{token}'];

const fcmToken = () => `fcm-${randomBytes(24).toString('base64url')}`;

describe('push (e2e)', () => {
  let t: TestApp;
  let a: Actor;
  let b: Actor;

  beforeAll(async () => {
    t = await createTestApp();
    [a, b] = await Promise.all([signUp(t), signUp(t)]);
  });
  afterAll(() => t.close());

  describe('POST /push/devices', () => {
    it('is 401 without a token', async () => {
      const res = await client(t).post('/push/devices', {
        token: fcmToken(),
        platform: 'IOS',
      });
      expect(res.status).toBe(401);
    });

    it('registers a device with the default language', async () => {
      const token = fcmToken();
      const res = await client(t, a).post('/push/devices', {
        token,
        platform: 'ANDROID',
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        id: expect.any(String),
        userId: a.id,
        token,
        platform: 'ANDROID',
        lang: 'ar-EG',
      });
      const row = await t.prisma.deviceToken.findUnique({ where: { token } });
      expect(row?.userId).toBe(a.id);
    });

    it('is idempotent and moves a token to whoever registers it last', async () => {
      const token = fcmToken();
      const first = await client(t, a).post('/push/devices', {
        token,
        platform: 'IOS',
        lang: 'en',
      });
      const again = await client(t, a).post('/push/devices', {
        token,
        platform: 'IOS',
        lang: 'en',
      });
      expect(again.body.id).toBe(first.body.id);
      const moved = await client(t, b).post('/push/devices', {
        token,
        platform: 'IOS',
        lang: 'ar',
      });
      expect(moved.status).toBe(201);
      expect(moved.body).toMatchObject({
        id: first.body.id,
        userId: b.id,
        lang: 'ar',
      });
      expect(await t.prisma.deviceToken.count({ where: { token } })).toBe(1);
    });

    it.each([
      ['an unknown field', { token: 't', platform: 'IOS', extra: 1 }],
      ['a missing token', { platform: 'IOS' }],
      ['an unknown platform', { token: 't', platform: 'WINDOWS' }],
      ['an unsupported language', { token: 't', platform: 'IOS', lang: 'fr' }],
      ['an over-long token', { token: 'x'.repeat(513), platform: 'IOS' }],
    ])('is 400 for %s', async (_label, body) => {
      const res = await client(t, a).post('/push/devices', body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION');
    });
  });

  describe('DELETE /push/devices/{token}', () => {
    it('is 401 without a token', async () => {
      const res = await client(t).delete(`/push/devices/${fcmToken()}`);
      expect(res.status).toBe(401);
    });

    it('removes the device', async () => {
      const token = fcmToken();
      await client(t, a).post('/push/devices', { token, platform: 'IOS' });
      const res = await client(t, a).delete(`/push/devices/${token}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ removed: true });
      expect(
        await t.prisma.deviceToken.findUnique({ where: { token } }),
      ).toBeNull();
    });

    it("leaves another user's device registered", async () => {
      const token = fcmToken();
      await client(t, a).post('/push/devices', { token, platform: 'IOS' });
      const other = await signUp(t);
      const res = await client(t, other).delete(`/push/devices/${token}`);
      expect(res.status).toBe(200);
      expect(
        await t.prisma.deviceToken.findUnique({ where: { token } }),
      ).not.toBeNull();
    });

    it('is idempotent for an unknown token', async () => {
      const res = await client(t, a).delete(`/push/devices/${fcmToken()}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ removed: true });
    });
  });
});
