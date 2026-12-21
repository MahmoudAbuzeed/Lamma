import { execFileSync } from 'child_process';
import { randomUUID } from 'crypto';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import sharp from 'sharp';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, client, devUser, signUp } from '../kit/actors';

export const COVERS = [
  'POST /media/presign',
  'POST /media/{id}/complete',
  'GET /media/{id}',
  'GET /media/{id}/avatar',
  'GET /media/{id}/cover',
  'DELETE /media/{id}',
  'PUT /files/upload/{token}',
  'GET /files/{*path}',
];

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
const FFMPEG = hasFfmpeg();

const png = (width = 1920, height = 1080) =>
  sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 200, g: 40, b: 90 },
    },
  })
    .png()
    .toBuffer();

describe('media and files (e2e)', () => {
  let t: TestApp;
  let owner: Actor;
  let other: Actor;

  /** Absolute API URLs carry API_PUBLIC_URL; this app listens elsewhere. */
  const local = (url: string) => new URL(url).pathname;

  const presign = (
    who: Actor,
    body: Record<string, unknown> = {
      kind: 'IMAGE',
      mime: 'image/png',
      bytes: 10,
    },
  ) => client(t, who).post('/media/presign', body);

  const put = (uploadUrl: string, body: Buffer, mime = 'image/png') =>
    t.http.put(local(uploadUrl)).set('content-type', mime).send(body);

  const settle = async (who: Actor, id: string) => {
    for (let i = 0; i < 150; i++) {
      const res = await client(t, who).get(`/media/${id}`);
      if (res.body.status !== 'PROCESSING') return res.body;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`media ${id} still PROCESSING`);
  };

  /** presign → PUT → complete → poll, as the app does. */
  const uploadAndProcess = async (
    who: Actor,
    kind: 'IMAGE' | 'AUDIO',
    mime: string,
    body: Buffer,
    complete: object = {},
  ) => {
    const p = await presign(who, {
      kind,
      mime,
      bytes: body.length,
      attribution: 'e2e',
    });
    expect(p.status).toBe(201);
    const up = await put(
      p.body.uploadUrl,
      body,
      p.body.headers['content-type'],
    );
    expect(up.status).toBe(200);
    const done = await client(t, who).post(
      `/media/${p.body.assetId}/complete`,
      complete,
    );
    expect(done.status).toBe(201);
    expect(done.body.status).toBe('PROCESSING');
    return settle(who, p.body.assetId);
  };

  beforeAll(async () => {
    t = await createTestApp();
    [owner, other] = await Promise.all([
      signUp(t, { locale: 'en' }),
      signUp(t),
    ]);
  });
  beforeEach(() => resetThrottles(t));
  afterAll(async () => {
    t.ai.respondWith(null);
    await t.close();
  });

  describe('POST /media/presign', () => {
    it('is 401 without a token', async () => {
      const res = await client(t).post('/media/presign', {
        kind: 'IMAGE',
        mime: 'image/png',
        bytes: 10,
      });
      expect(res.status).toBe(401);
    });

    it('reserves a PENDING asset and returns a local PUT target', async () => {
      const res = await presign(owner, {
        kind: 'IMAGE',
        mime: 'image/png',
        bytes: 123,
        attribution: 'me',
      });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        assetId: expect.any(String),
        uploadUrl: expect.stringContaining('/api/files/upload/'),
        method: 'PUT',
        headers: { 'content-type': 'image/png' },
        expiresInSec: 900,
      });
      const row = await t.prisma.mediaAsset.findUniqueOrThrow({
        where: { id: res.body.assetId },
      });
      expect(row).toMatchObject({
        ownerId: owner.id,
        status: 'PENDING',
        bytes: 123,
        attribution: 'me',
        s3Key: `uploads/${owner.id}/${res.body.assetId}/original.png`,
      });
    });

    it.each([
      ['IMAGE', 'audio/mpeg'],
      ['AUDIO', 'image/png'],
      ['VIDEO', 'video/webm'],
    ])('is UNSUPPORTED_MIME for %s %s', async (kind, mime) => {
      const res = await presign(owner, { kind, mime, bytes: 10 });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('UNSUPPORTED_MIME');
    });

    it('is FILE_TOO_LARGE above the kind limit', async () => {
      const res = await presign(owner, {
        kind: 'IMAGE',
        mime: 'image/png',
        bytes: 10 * 1024 * 1024 + 1,
      });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        code: 'FILE_TOO_LARGE',
        params: { maxMb: 10 },
      });
    });

    it.each([
      [
        'an unknown field',
        { kind: 'IMAGE', mime: 'image/png', bytes: 1, x: 1 },
      ],
      ['an unknown kind', { kind: 'PDF', mime: 'image/png', bytes: 1 }],
      ['zero bytes', { kind: 'IMAGE', mime: 'image/png', bytes: 0 }],
      ['more than 60 MB', { kind: 'VIDEO', mime: 'video/mp4', bytes: 63e6 }],
      ['a missing mime', { kind: 'IMAGE', bytes: 1 }],
    ])('is 400 for %s', async (_label, body) => {
      const res = await presign(owner, body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION');
    });
  });

  describe('PUT /files/upload/{token}', () => {
    it('stores the raw body under the signed key', async () => {
      const body = Buffer.from('raw-bytes');
      const p = await presign(owner, {
        kind: 'IMAGE',
        mime: 'image/png',
        bytes: body.length,
      });
      const res = await put(p.body.uploadUrl, body);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true });
      const row = await t.prisma.mediaAsset.findUniqueOrThrow({
        where: { id: p.body.assetId },
      });
      const file = await t.http.get(`/api/files/${row.s3Key}`);
      expect(file.status).toBe(200);
      expect(Buffer.from(file.body).toString()).toBe('raw-bytes');
    });

    it('is UPLOAD_TOKEN_INVALID for a forged or garbage token', async () => {
      const p = await presign(owner);
      const token = local(p.body.uploadUrl).split('/').pop()!;
      const [payload, sig] = token.split('.');
      const forged = Buffer.from(
        JSON.stringify({
          key: `uploads/${other.id}/x/original.png`,
          contentType: 'image/png',
          bytes: 10,
          exp: Date.now() + 60_000,
        }),
      ).toString('base64url');
      for (const bad of [`${forged}.${sig}`, `${payload}.AAAA`, 'garbage']) {
        const res = await t.http
          .put(`/api/files/upload/${bad}`)
          .set('content-type', 'image/png')
          .send(Buffer.from('x'));
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('UPLOAD_TOKEN_INVALID');
      }
    });

    it('is UPLOAD_BODY_EMPTY without a body', async () => {
      const p = await presign(owner);
      const res = await t.http
        .put(local(p.body.uploadUrl))
        .set('content-type', 'image/png');
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('UPLOAD_BODY_EMPTY');
    });

    it('is UPLOAD_BODY_TOO_LARGE beyond the presigned size', async () => {
      const p = await presign(owner, {
        kind: 'IMAGE',
        mime: 'image/png',
        bytes: 100,
      });
      const res = await put(p.body.uploadUrl, Buffer.alloc(100 * 1.05 + 1100));
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('UPLOAD_BODY_TOO_LARGE');
    });
  });

  describe('POST /media/{id}/complete', () => {
    it('is 401 without a token', async () => {
      const res = await client(t).post(`/media/${randomUUID()}/complete`);
      expect(res.status).toBe(401);
    });

    it('is 404 for an unknown asset and 403 for another owner', async () => {
      const unknown = await client(t, owner).post(
        `/media/${randomUUID()}/complete`,
      );
      expect(unknown.status).toBe(404);
      expect(unknown.body.code).toBe('MEDIA_NOT_FOUND');
      const p = await presign(owner);
      const res = await client(t, other).post(
        `/media/${p.body.assetId}/complete`,
      );
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('NOT_MEDIA_OWNER');
    });

    it('is UPLOAD_MISSING before the PUT', async () => {
      const p = await presign(owner);
      const res = await client(t, owner).post(
        `/media/${p.body.assetId}/complete`,
      );
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('UPLOAD_MISSING');
    });

    it('is FILE_TOO_LARGE when the stored file exceeds the kind limit', async () => {
      const max = 10 * 1024 * 1024;
      const p = await presign(owner, {
        kind: 'IMAGE',
        mime: 'image/png',
        bytes: max,
      });
      expect(
        (await put(p.body.uploadUrl, Buffer.alloc(max + 512))).status,
      ).toBe(200);
      const res = await client(t, owner).post(
        `/media/${p.body.assetId}/complete`,
      );
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('FILE_TOO_LARGE');
    });

    it.each([
      ['an unknown field', { foo: 1 }],
      ['a negative start', { startMs: -1 }],
      ['a zero end', { endMs: 0 }],
    ])('is 400 for %s', async (_label, body) => {
      const p = await presign(owner);
      const res = await client(t, owner).post(
        `/media/${p.body.assetId}/complete`,
        body,
      );
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION');
    });

    it('marks a corrupt image FAILED', async () => {
      const asset = await uploadAndProcess(
        owner,
        'IMAGE',
        'image/png',
        Buffer.from('not an image'),
      );
      expect(asset.status).toBe('FAILED');
      expect(asset.error).toEqual(expect.any(String));
    });
  });

  describe('image pipeline', () => {
    let img: any;
    beforeAll(async () => {
      const dev = await devUser(t, 1);
      img = await uploadAndProcess(dev, 'IMAGE', 'image/png', await png());
    });

    it('processes a 1920x1080 PNG to READY with every variant', () => {
      expect(img).toMatchObject({
        status: 'READY',
        kind: 'IMAGE',
        mime: 'image/png',
        width: 1920,
        height: 1080,
        attribution: 'e2e',
        moderation: { status: 'skipped' },
      });
      expect(Object.keys(img.urls.variants).sort()).toEqual([
        '1600',
        '800',
        'thumb',
      ]);
      expect(img.urls.original).toEqual(expect.any(String));
    });

    it('GET /files serves the 800 px webp variant', async () => {
      const res = await t.http
        .get(local(img.urls.variants['800']))
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('image/webp');
      expect(res.headers['cache-control']).toBe('public, max-age=3600');
      const meta = await sharp(res.body as Buffer).metadata();
      expect([meta.format, meta.width, meta.height]).toEqual([
        'webp',
        800,
        450,
      ]);
    });

    it('GET /files serves the thumb and the original', async () => {
      const thumb = await t.http.get(local(img.urls.variants.thumb));
      expect(thumb.status).toBe(200);
      const original = await t.http.get(local(img.urls.original));
      expect(original.status).toBe(200);
      expect(original.headers['content-type']).toBe('image/png');
    });

    it('GET /media/{id} shows a READY asset to anyone', async () => {
      const anon = await client(t).get(`/media/${img.id}`);
      expect(anon.status).toBe(200);
      expect(anon.body).toMatchObject({ id: img.id, status: 'READY' });
      const stranger = await client(t, other).get(`/media/${img.id}`);
      expect(stranger.body.urls).toEqual(img.urls);
    });

    it('complete is idempotent once processed', async () => {
      const dev = await devUser(t, 1);
      const res = await client(t, dev).post(`/media/${img.id}/complete`);
      expect(res.status).toBe(201);
      expect(res.body.status).toBe('READY');
    });
  });

  describe('moderation', () => {
    it('rejects an unsafe image and explains why in the owner locale', async () => {
      t.ai.respondWith(() => ({
        safe: false,
        categories: ['gore'],
        tags: ['red'],
        reason: 'blood',
      }));
      try {
        const asset = await uploadAndProcess(
          owner,
          'IMAGE',
          'image/png',
          await png(64, 64),
        );
        expect(asset.status).toBe('REJECTED');
        expect(asset.moderation).toMatchObject({
          status: 'rejected',
          categories: ['gore'],
        });
        expect(asset.error).toBe('Rejected by moderation: blood');
        const anon = await client(t).get(`/media/${asset.id}`);
        expect(anon.status).toBe(404);
      } finally {
        t.ai.respondWith(null);
      }
    });
  });

  describe('GET /media/{id}', () => {
    it('hides an unprocessed asset from everyone but its owner', async () => {
      const p = await presign(owner);
      const mine = await client(t, owner).get(`/media/${p.body.assetId}`);
      expect(mine.status).toBe(200);
      expect(mine.body).toMatchObject({
        status: 'PENDING',
        urls: { variants: {} },
      });
      for (const who of [client(t), client(t, other)]) {
        const res = await who.get(`/media/${p.body.assetId}`);
        expect(res.status).toBe(404);
        expect(res.body.code).toBe('MEDIA_NOT_FOUND');
      }
    });

    it('is 404 for an unknown id', async () => {
      const res = await client(t).get(`/media/${randomUUID()}`);
      expect(res.status).toBe(404);
    });
  });

  describe('GET /files/{*path}', () => {
    it.each([
      ['a missing file', '/api/files/uploads/nobody/x/original.png'],
      ['a traversal', '/api/files/uploads/..%2F..%2Fpackage.json'],
      ['a dot-dot segment', '/api/files/uploads/%2E%2E/%2E%2E/package.json'],
      ['an absolute path', '/api/files/%2Fetc%2Fpasswd'],
    ])('is 404 for %s', async (_label, path) => {
      const res = await t.http.get(path);
      expect(res.status).toBe(404);
    });
  });

  describe('DELETE /media/{id}', () => {
    it('is 401 without a token', async () => {
      const res = await client(t).delete(`/media/${randomUUID()}`);
      expect(res.status).toBe(401);
    });

    it('is 404 for an unknown id', async () => {
      const res = await client(t, owner).delete(`/media/${randomUUID()}`);
      expect(res.status).toBe(404);
    });

    it('removes the row and every stored file, owner only', async () => {
      const asset = await uploadAndProcess(
        owner,
        'IMAGE',
        'image/png',
        await png(320, 200),
      );
      expect(asset.status).toBe('READY');
      const denied = await client(t, other).delete(`/media/${asset.id}`);
      expect(denied.status).toBe(403);

      const res = await client(t, owner).delete(`/media/${asset.id}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ removed: true });
      expect((await client(t, owner).get(`/media/${asset.id}`)).status).toBe(
        404,
      );
      for (const url of [
        asset.urls.original,
        ...Object.values(asset.urls.variants),
      ] as string[])
        expect((await t.http.get(local(url))).status).toBe(404);
    });
  });

  describe('profile picture', () => {
    const square = () => png(512, 512);
    const me = async (who: Actor) =>
      (await client(t, who).get('/auth/me')).body;
    const upload = async (who: Actor) => {
      const asset = await uploadAndProcess(
        who,
        'IMAGE',
        'image/png',
        await square(),
      );
      expect(asset.status).toBe('READY');
      return asset;
    };

    it('sets the picture from an uploaded image and serves it without a token', async () => {
      const u = await signUp(t);
      const asset = await upload(u);
      const res = await client(t, u).patch('/auth/me', {
        avatarMediaId: asset.id,
      });
      expect(res.status).toBe(200);
      expect(res.body.avatarUrl).toMatch(
        new RegExp(`/api/media/${asset.id}/avatar$`),
      );
      expect(res.body).not.toHaveProperty('avatarMediaId');

      const link = await t.http.get(local(res.body.avatarUrl)).redirects(0);
      expect(link.status).toBe(302);
      expect(link.headers['cache-control']).toBe('public, max-age=300');
      // A page on another origin shows it: the admin pages, a web client.
      expect(link.headers['cross-origin-resource-policy']).toBe('cross-origin');
      expect(link.headers.location).toBe(asset.urls.variants.thumb);

      const img = await t.http
        .get(local(link.headers.location))
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        });
      expect(img.status).toBe(200);
      const meta = await sharp(img.body as Buffer).metadata();
      expect([meta.format, meta.width, meta.height]).toEqual([
        'webp',
        200,
        200,
      ]);
    });

    it('is not rate limited: a screen of avatars loads from one address', async () => {
      const u = await signUp(t);
      const asset = await upload(u);
      const one = client(t);
      const hits = await Promise.all(
        Array.from({ length: 25 }, () =>
          one.get(`/media/${asset.id}/avatar`).redirects(0),
        ),
      );
      expect(hits.map((h) => h.status)).toEqual(Array(25).fill(302));
    });

    it('a cover redirects to the 800 px image, from one address without a limit', async () => {
      const u = await signUp(t);
      const asset = await upload(u);
      const one = client(t);
      const hits = await Promise.all(
        Array.from({ length: 25 }, () =>
          one.get(`/media/${asset.id}/cover`).redirects(0),
        ),
      );
      expect(hits.map((h) => h.status)).toEqual(Array(25).fill(302));
      expect(hits[0].headers.location).toMatch(/\/800\.webp/);
      expect(hits[0].headers['cross-origin-resource-policy']).toBe(
        'cross-origin',
      );
      expect(
        (await one.get(`/media/no-such-asset/cover`).redirects(0)).status,
      ).toBe(404);
    });

    it('refuses an asset that is not a READY image of the caller', async () => {
      const u = await signUp(t);
      const foreign = await upload(other);
      const pending = await presign(u);
      t.ai.respondWith(() => ({
        safe: false,
        categories: ['gore'],
        tags: [],
        reason: 'blood',
      }));
      let rejected: any;
      try {
        rejected = await uploadAndProcess(
          u,
          'IMAGE',
          'image/png',
          await square(),
        );
      } finally {
        t.ai.respondWith(null);
      }
      expect(rejected.status).toBe('REJECTED');

      for (const [id, status, code] of [
        [foreign.id, 403, 'NOT_MEDIA_OWNER'],
        [pending.body.assetId, 400, 'MEDIA_NOT_READY'],
        [rejected.id, 400, 'MEDIA_NOT_READY'],
        [randomUUID(), 404, 'MEDIA_NOT_FOUND'],
      ] as const) {
        const res = await client(t, u).patch('/auth/me', { avatarMediaId: id });
        expect([res.status, res.body.code]).toEqual([status, code]);
      }
      expect((await me(u)).avatarUrl).toBeNull();
      for (const id of [pending.body.assetId, rejected.id, randomUUID()])
        expect(
          (await client(t).get(`/media/${id}/avatar`).redirects(0)).status,
        ).toBe(404);
    });

    it('accepts only null for avatarUrl and a UUID for avatarMediaId', async () => {
      const u = await signUp(t);
      for (const body of [
        { avatarUrl: 'https://example.com/a.png' },
        { avatarUrl: '' },
        { avatarMediaId: 'not-a-uuid' },
        { avatarMediaId: 7 },
      ]) {
        const res = await client(t, u).patch('/auth/me', body);
        expect([res.status, res.body.code]).toEqual([400, 'VALIDATION']);
      }
      const row = await t.prisma.user.findUniqueOrThrow({
        where: { id: u.id },
      });
      expect(row.avatarUrl).toBeNull();
    });

    it('deletes the picture it replaces and keeps other fields', async () => {
      const u = await signUp(t);
      const first = await upload(u);
      const second = await upload(u);
      await client(t, u).patch('/auth/me', {
        avatarMediaId: first.id,
        bio: 'a',
      });
      const res = await client(t, u).patch('/auth/me', {
        avatarMediaId: second.id,
      });
      expect(res.body).toMatchObject({ bio: 'a' });
      expect(res.body.avatarUrl).toContain(second.id);
      for (let i = 0; i < 50; i++) {
        if (
          !(await t.prisma.mediaAsset.findUnique({ where: { id: first.id } }))
        )
          break;
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(
        await t.prisma.mediaAsset.findUnique({ where: { id: first.id } }),
      ).toBeNull();
      expect(
        (await client(t).get(`/media/${first.id}/avatar`).redirects(0)).status,
      ).toBe(404);
      expect(
        (await client(t).get(`/media/${second.id}/avatar`).redirects(0)).status,
      ).toBe(302);
    });

    it.each([
      ['avatarMediaId: null', { avatarMediaId: null }],
      ['avatarUrl: null', { avatarUrl: null }],
    ])('removes the picture with %s', async (_label, body) => {
      const u = await signUp(t);
      const asset = await upload(u);
      await client(t, u).patch('/auth/me', { avatarMediaId: asset.id });
      const res = await client(t, u).patch('/auth/me', body);
      expect(res.status).toBe(200);
      expect(res.body.avatarUrl).toBeNull();
      const row = await t.prisma.user.findUniqueOrThrow({
        where: { id: u.id },
      });
      expect(row.avatarMediaId).toBeNull();
    });

    it('DELETE /media/{id} of the current picture clears the profile', async () => {
      const u = await signUp(t);
      const asset = await upload(u);
      await client(t, u).patch('/auth/me', { avatarMediaId: asset.id });
      expect((await client(t, u).delete(`/media/${asset.id}`)).status).toBe(
        200,
      );
      expect((await me(u)).avatarUrl).toBeNull();
    });
  });

  describe('audio pipeline', () => {
    const audioIt = FFMPEG ? it : it.skip;

    audioIt(
      'trims a 20 s WAV to the 15 s cap from startMs and serves AAC (needs ffmpeg on PATH)',
      async () => {
        const dir = mkdtempSync(join(tmpdir(), 'e2e-audio-'));
        try {
          const wav = join(dir, 'tone.wav');
          execFileSync(
            'ffmpeg',
            [
              '-y',
              '-f',
              'lavfi',
              '-i',
              'sine=frequency=440:duration=20',
              '-ac',
              '1',
              '-ar',
              '16000',
              wav,
            ],
            { stdio: 'ignore' },
          );
          const dev = await devUser(t, 1);
          const audio = await uploadAndProcess(
            dev,
            'AUDIO',
            'audio/wav',
            readFileSync(wav),
            { startMs: 2000 },
          );
          expect(audio.status).toBe('READY');
          expect(audio.durationMs).toBeGreaterThanOrEqual(14_000);
          expect(audio.durationMs).toBeLessThanOrEqual(15_500);
          expect(audio.urls.variants.aac).toEqual(expect.any(String));
          const res = await t.http
            .get(local(audio.urls.variants.aac))
            .buffer(true)
            .parse((r, cb) => {
              const chunks: Buffer[] = [];
              r.on('data', (c: Buffer) => chunks.push(c));
              r.on('end', () => cb(null, Buffer.concat(chunks)));
            });
          expect(res.status).toBe(200);
          expect(res.headers['content-type']).toBe('audio/mp4');
          expect((res.body as Buffer).length).toBeGreaterThan(1000);
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
      60_000,
    );
  });

  describe('taxonomy and preload', () => {
    it('serves 16 categories and 5 maps with regions', async () => {
      const cats = await client(t).get('/categories');
      const maps = await client(t).get('/maps');
      expect(cats.status).toBe(200);
      expect(cats.body).toHaveLength(16);
      expect(maps.body).toHaveLength(5);
      const map = await client(t).get(`/maps/${maps.body[0].slug}`);
      expect(map.status).toBe(200);
      expect(map.body.slug).toBe(maps.body[0].slug);
      expect(Object.keys(map.body.regions).length).toBeGreaterThan(0);
    });

    it('a slideshow fixture lists its media in preload', async () => {
      const dev = await devUser(t, 1);
      const list = await client(t).get('/quizzes?limit=50&format=SLIDESHOW');
      expect(list.status).toBe(200);
      expect(list.body.items.length).toBeGreaterThan(0);
      const q = await client(t, dev).get(`/quizzes/${list.body.items[0].id}`);
      expect(q.status).toBe(200);
      expect(q.body.preload.length).toBeGreaterThan(0);
      for (const p of q.body.preload)
        expect(p).toMatchObject({
          id: expect.any(String),
          assetId: expect.any(String),
          kind: expect.stringMatching(/^(image|audio|video)$/),
          status: expect.any(String),
        });
    });
  });
});
