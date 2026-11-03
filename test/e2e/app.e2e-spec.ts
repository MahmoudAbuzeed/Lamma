import { createTestApp, TestApp } from '../kit/app';
import { client, signUp } from '../kit/actors';

export const COVERS = ['GET /', 'GET /health'];

describe('app (e2e)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  it('GET /health reports ok', async () => {
    const res = await client(t).get('/health');
    expect(res.status).toBe(200);
  });

  it('GET / answers', async () => {
    const res = await client(t).get('');
    expect(res.status).toBeLessThan(400);
  });

  it('signs a user up through the fake mailer', async () => {
    const a = await signUp(t);
    const me = await client(t, a).get('/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.email).toBe(a.email);
  });
});
