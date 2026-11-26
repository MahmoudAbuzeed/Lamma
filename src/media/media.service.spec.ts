import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import sharp from 'sharp';
import { MediaService } from './media.service';
import { LocalDriver, S3Driver } from './storage';
import { QUEUES } from '../queue/queue.constants';
import {
  makeConfig,
  makePrisma,
  makeQueue,
  PrismaMock,
} from '../../test/kit/mocks';

const OWNER = 'owner-1';
const API = 'http://api.test';

function asset(over: Record<string, unknown> = {}) {
  return {
    id: 'a1',
    ownerId: OWNER,
    kind: 'IMAGE',
    s3Key: `uploads/${OWNER}/a1/original.png`,
    mime: 'image/png',
    bytes: 100,
    status: 'PENDING',
    width: null,
    height: null,
    durationMs: null,
    attribution: null,
    error: null,
    moderation: null,
    variants: null,
    phash: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    ...over,
  };
}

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

describe('MediaService', () => {
  let dir: string;
  let prisma: PrismaMock;
  let queue: ReturnType<typeof makeQueue>;
  let ai: { isAvailable: jest.Mock; generateJson: jest.Mock };
  let svc: MediaService;
  const make = (env: Record<string, unknown>) =>
    new MediaService(
      prisma as never,
      queue as never,
      ai as never,
      makeConfig(env) as never,
    );

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'lamma-media-spec-'));
    prisma = makePrisma();
    queue = makeQueue();
    ai = { isAvailable: jest.fn(() => false), generateJson: jest.fn() };
    svc = make({
      MEDIA_DRIVER: 'local',
      LOCAL_MEDIA_DIR: dir,
      API_PUBLIC_URL: `${API}/`,
    });
    await svc.onModuleInit();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  describe('driver selection', () => {
    const s3 = {
      S3_BUCKET: 'b',
      S3_ACCESS_KEY_ID: 'k',
      S3_SECRET_ACCESS_KEY: 's',
    };

    it.each([
      ['auto with S3 credentials', { ...s3 }, S3Driver],
      ['s3 with credentials', { MEDIA_DRIVER: 's3', ...s3 }, S3Driver],
      [
        'auto in production with a bucket and the task role',
        { S3_BUCKET: 'b', NODE_ENV: 'production' },
        S3Driver,
      ],
      ['auto with a bucket and no keys', { S3_BUCKET: 'b' }, LocalDriver],
      [
        's3 with a bucket and the task role',
        { MEDIA_DRIVER: 's3', S3_BUCKET: 'b', NODE_ENV: 'production' },
        S3Driver,
      ],
      ['auto without credentials', {}, LocalDriver],
      [
        'local even with credentials',
        { MEDIA_DRIVER: 'local', ...s3 },
        LocalDriver,
      ],
    ])('%s', (_label, env, type) => {
      expect(make(env).storage).toBeInstanceOf(type);
    });

    it.each([
      ['s3 without a bucket', { MEDIA_DRIVER: 's3' }],
      ['production without S3', { NODE_ENV: 'production' }],
    ])('has no storage for %s', (_label, env) => {
      const m = make(env);
      expect(m.storage).toBeNull();
      expect(m.isConfigured()).toBe(false);
    });

    it('registers the media worker on init', () => {
      expect(queue.worker).toHaveBeenCalledWith(
        QUEUES.MEDIA,
        expect.any(Function),
        { concurrency: 2 },
      );
    });

    it('skips the worker when storage is missing', async () => {
      const q = makeQueue();
      const m = new MediaService(
        prisma as never,
        q as never,
        ai as never,
        makeConfig({ NODE_ENV: 'production' }) as never,
      );
      await m.onModuleInit();
      expect(q.worker).not.toHaveBeenCalled();
    });
  });

  describe('presign', () => {
    it('is MEDIA_UNAVAILABLE without storage', async () => {
      const m = make({ NODE_ENV: 'production' });
      await expect(
        m.presign(OWNER, { kind: 'IMAGE', mime: 'image/png', bytes: 1 }),
      ).rejects.toMatchObject({ response: { code: 'MEDIA_UNAVAILABLE' } });
    });

    it.each([
      ['IMAGE', 'audio/mpeg'],
      ['AUDIO', 'image/png'],
      ['VIDEO', 'video/webm'],
    ] as const)('rejects %s with %s', async (kind, mime) => {
      await expect(
        svc.presign(OWNER, { kind, mime, bytes: 1 }),
      ).rejects.toMatchObject({ response: { code: 'UNSUPPORTED_MIME' } });
    });

    it.each([
      ['IMAGE', 'image/png', 10],
      ['AUDIO', 'audio/wav', 20],
      ['VIDEO', 'video/mp4', 50],
    ] as const)('caps %s at %d MB', async (kind, mime, mb) => {
      await expect(
        svc.presign(OWNER, { kind, mime, bytes: mb * 1024 * 1024 + 1 }),
      ).rejects.toMatchObject({
        response: { code: 'FILE_TOO_LARGE', params: { maxMb: mb } },
      });
      await expect(
        svc.presign(OWNER, { kind, mime, bytes: mb * 1024 * 1024 }),
      ).resolves.toBeDefined();
    });

    it.each([
      ['audio/mpeg', 'mp3'],
      ['audio/x-m4a', 'm4a'],
      ['image/jpeg', 'jpeg'],
    ])('names a %s upload original.%s', async (mime, ext) => {
      const kind = mime.startsWith('audio') ? 'AUDIO' : 'IMAGE';
      const res = await svc.presign(OWNER, { kind, mime, bytes: 10 });
      const data = prisma.mediaAsset.create.mock.calls[0][0].data;
      expect(data.s3Key).toBe(
        `uploads/${OWNER}/${res.assetId}/original.${ext}`,
      );
    });

    it('reserves a PENDING asset and returns a signed PUT target', async () => {
      const res = await svc.presign(OWNER, {
        kind: 'IMAGE',
        mime: 'image/png',
        bytes: 123,
        attribution: 'me',
      });
      expect(res).toMatchObject({
        method: 'PUT',
        headers: { 'content-type': 'image/png' },
        expiresInSec: 900,
      });
      expect(res.uploadUrl.startsWith(`${API}/api/files/upload/`)).toBe(true);
      const data = prisma.mediaAsset.create.mock.calls[0][0].data;
      expect(data).toMatchObject({
        id: res.assetId,
        ownerId: OWNER,
        kind: 'IMAGE',
        bytes: 123,
        attribution: 'me',
        status: 'PENDING',
      });
      const token = res.uploadUrl.split('/').pop()!;
      expect(
        (svc.storage as LocalDriver).verifyUploadToken(token),
      ).toMatchObject({ key: data.s3Key, bytes: 123 });
    });
  });

  describe('complete', () => {
    it('is 404 for an unknown asset and 403 for another owner', async () => {
      prisma.mediaAsset.findUnique.mockResolvedValue(null);
      await expect(svc.complete(OWNER, 'a1', {})).rejects.toBeInstanceOf(
        NotFoundException,
      );
      prisma.mediaAsset.findUnique.mockResolvedValue(asset());
      await expect(svc.complete('other', 'a1', {})).rejects.toMatchObject({
        response: { code: 'NOT_MEDIA_OWNER' },
      });
    });

    it('is UPLOAD_MISSING before the PUT', async () => {
      prisma.mediaAsset.findUnique.mockResolvedValue(asset());
      await expect(svc.complete(OWNER, 'a1', {})).rejects.toMatchObject({
        response: { code: 'UPLOAD_MISSING' },
      });
    });

    it('rejects an uploaded file over the kind limit', async () => {
      const a = asset();
      prisma.mediaAsset.findUnique.mockResolvedValue(a);
      await svc.upload(
        a.s3Key,
        Buffer.alloc(10 * 1024 * 1024 + 1),
        'image/png',
      );
      await expect(svc.complete(OWNER, 'a1', {})).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('moves to PROCESSING and queues a job id without colons', async () => {
      const a = asset();
      prisma.mediaAsset.findUnique.mockResolvedValue(a);
      prisma.mediaAsset.update.mockResolvedValue({
        ...a,
        status: 'PROCESSING',
      });
      await svc.upload(a.s3Key, Buffer.from('x'), 'image/png');
      const view = await svc.complete(OWNER, 'a1', { startMs: 5, endMs: 10 });
      expect(view).toMatchObject({
        id: 'a1',
        status: 'PROCESSING',
        urls: { variants: {} },
      });
      expect(queue.add).toHaveBeenCalledWith(
        QUEUES.MEDIA,
        'process',
        { assetId: 'a1', startMs: 5, endMs: 10 },
        { jobId: 'media-a1' },
      );
      expect(queue.add.mock.calls[0][3]?.jobId).not.toContain(':');
    });

    it('returns the current view without requeueing once processed', async () => {
      prisma.mediaAsset.findUnique.mockResolvedValue(
        asset({ status: 'READY' }),
      );
      const view = await svc.complete(OWNER, 'a1', {});
      expect(view.status).toBe('READY');
      expect(queue.add).not.toHaveBeenCalled();
    });
  });

  describe('process (image)', () => {
    const run = async (row = asset({ status: 'PROCESSING' })) => {
      prisma.mediaAsset.findUnique.mockResolvedValue(row);
      await svc.upload(row.s3Key, await png(), 'image/png');
      await queue.run(QUEUES.MEDIA, {
        name: 'process',
        data: { assetId: row.id },
      });
      return prisma.mediaAsset.update.mock.calls.at(-1)![0].data;
    };

    it('writes webp tiers and a thumb, hashes, and goes READY with moderation skipped', async () => {
      const data = await run();
      expect(data).toMatchObject({
        status: 'READY',
        width: 1920,
        height: 1080,
        moderation: { status: 'skipped' },
        variants: {
          '1600': `uploads/${OWNER}/a1/1600.webp`,
          '800': `uploads/${OWNER}/a1/800.webp`,
          thumb: `uploads/${OWNER}/a1/thumb.webp`,
        },
      });
      expect(data.phash).toMatch(/^[0-9a-f]{16}$/);
      const tier = await sharp(
        await svc.storage!.get(`uploads/${OWNER}/a1/800.webp`),
      ).metadata();
      expect([tier.format, tier.width, tier.height]).toEqual([
        'webp',
        800,
        450,
      ]);
      const thumb = await sharp(
        await svc.storage!.get(`uploads/${OWNER}/a1/thumb.webp`),
      ).metadata();
      expect([thumb.width, thumb.height]).toEqual([200, 200]);
    });

    it('marks an unsafe image REJECTED with the reason', async () => {
      ai.isAvailable.mockReturnValue(true);
      ai.generateJson.mockResolvedValue({
        data: {
          safe: false,
          categories: ['gore'],
          tags: ['x'],
          reason: 'blood',
        },
      });
      const data = await run();
      expect(data.status).toBe('REJECTED');
      expect(data.moderation).toMatchObject({
        status: 'rejected',
        categories: ['gore'],
        reason: 'blood',
      });
      expect(data.error).toBe('Rejected by moderation: blood');
      const call = ai.generateJson.mock.calls[0][0];
      expect(call).toMatchObject({ tier: 'light', temperature: 0 });
      expect(call.images[0].mediaType).toBe('image/webp');
    });

    it('keeps a safe image and its tags', async () => {
      ai.isAvailable.mockReturnValue(true);
      ai.generateJson.mockResolvedValue({
        data: { safe: true, tags: ['cat'] },
      });
      const data = await run();
      expect(data.status).toBe('READY');
      expect(data.moderation).toMatchObject({ status: 'ok', tags: ['cat'] });
    });

    it('goes live as skipped when moderation fails', async () => {
      ai.isAvailable.mockReturnValue(true);
      ai.generateJson.mockRejectedValue(new Error('down'));
      const data = await run();
      expect(data.status).toBe('READY');
      expect(data.moderation).toEqual({ status: 'skipped' });
    });

    it('marks the asset FAILED and rethrows when the file is unreadable', async () => {
      const row = asset({ status: 'PROCESSING' });
      prisma.mediaAsset.findUnique.mockResolvedValue(row);
      await expect(
        queue.run(QUEUES.MEDIA, { name: 'process', data: { assetId: 'a1' } }),
      ).rejects.toThrow();
      expect(prisma.mediaAsset.update.mock.calls[0][0].data.status).toBe(
        'FAILED',
      );
    });

    it('rejects video for now', async () => {
      const row = asset({ kind: 'VIDEO', s3Key: 'uploads/o/a1/original.mp4' });
      prisma.mediaAsset.findUnique.mockResolvedValue(row);
      await svc.upload(row.s3Key, Buffer.from('v'), 'video/mp4');
      await queue.run(QUEUES.MEDIA, {
        name: 'process',
        data: { assetId: 'a1' },
      });
      expect(prisma.mediaAsset.update.mock.calls[0][0].data.status).toBe(
        'REJECTED',
      );
    });

    it('ignores a job for a deleted asset', async () => {
      prisma.mediaAsset.findUnique.mockResolvedValue(null);
      await queue.run(QUEUES.MEDIA, {
        name: 'process',
        data: { assetId: 'x' },
      });
      expect(prisma.mediaAsset.update).not.toHaveBeenCalled();
    });
  });

  describe('reads', () => {
    it('hides a non-READY asset from everyone but its owner', async () => {
      prisma.mediaAsset.findUnique.mockResolvedValue(asset());
      await expect(svc.get('other', 'a1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(svc.get(undefined, 'a1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(svc.get(OWNER, 'a1')).resolves.toMatchObject({
        status: 'PENDING',
        urls: { variants: {} },
      });
    });

    it('returns public URLs for every variant of a READY asset', async () => {
      prisma.mediaAsset.findUnique.mockResolvedValue(
        asset({ status: 'READY', variants: { '800': 'k/800.webp' } }),
      );
      const view = await svc.get(undefined, 'a1');
      expect(view.urls).toEqual({
        original: `${API}/api/files/uploads/${OWNER}/a1/original.png`,
        variants: { '800': `${API}/api/files/k/800.webp` },
      });
    });

    it('localizes the moderation rejection', async () => {
      prisma.mediaAsset.findUnique.mockResolvedValue(
        asset({
          status: 'REJECTED',
          moderation: { status: 'rejected', reason: 'gore' },
        }),
      );
      expect((await svc.get(OWNER, 'a1', 'en')).error).toBe(
        'Rejected by moderation: gore',
      );
    });

    it('urlFor is empty without storage', async () => {
      expect(await make({ NODE_ENV: 'production' }).urlFor('k')).toBe('');
    });
  });

  describe('remove', () => {
    it('deletes every stored key and the row', async () => {
      const a = asset({
        status: 'READY',
        variants: { thumb: 'uploads/o/a1/thumb.webp' },
      });
      prisma.mediaAsset.findUnique.mockResolvedValue(a);
      await svc.upload(a.s3Key, Buffer.from('o'), 'image/png');
      await svc.upload(
        'uploads/o/a1/thumb.webp',
        Buffer.from('t'),
        'image/webp',
      );
      await expect(svc.remove(OWNER, 'a1')).resolves.toEqual({ removed: true });
      expect(await svc.storage!.head(a.s3Key)).toBeNull();
      expect(await svc.storage!.head('uploads/o/a1/thumb.webp')).toBeNull();
      expect(prisma.mediaAsset.delete).toHaveBeenCalledWith({
        where: { id: 'a1' },
      });
    });

    it('takes the picture off a profile that was showing the asset', async () => {
      prisma.mediaAsset.findUnique.mockResolvedValue(asset());
      await svc.remove(OWNER, 'a1');
      expect(prisma.user.updateMany).toHaveBeenCalledWith({
        where: { id: OWNER, avatarMediaId: 'a1' },
        data: { avatarMediaId: null, avatarUrl: null },
      });
    });

    it('is 403 for another owner', async () => {
      prisma.mediaAsset.findUnique.mockResolvedValue(asset());
      await expect(svc.remove('other', 'a1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(prisma.mediaAsset.delete).not.toHaveBeenCalled();
      expect(prisma.user.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('profile pictures', () => {
    const ready = (over: Record<string, unknown> = {}) =>
      asset({
        status: 'READY',
        variants: { '800': 'k/800.webp', thumb: 'k/thumb.webp' },
        ...over,
      });

    it('accepts only a READY image the caller owns', async () => {
      prisma.mediaAsset.findUnique.mockResolvedValue(null);
      await expect(svc.assertAvatarAsset(OWNER, 'a1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      prisma.mediaAsset.findUnique.mockResolvedValue(ready());
      await expect(svc.assertAvatarAsset('other', 'a1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      prisma.mediaAsset.findUnique.mockResolvedValue(ready({ kind: 'AUDIO' }));
      await expect(svc.assertAvatarAsset(OWNER, 'a1')).rejects.toMatchObject({
        response: { code: 'NOT_AN_IMAGE' },
      });
      for (const status of ['PENDING', 'PROCESSING', 'REJECTED', 'FAILED']) {
        prisma.mediaAsset.findUnique.mockResolvedValue(ready({ status }));
        await expect(svc.assertAvatarAsset(OWNER, 'a1')).rejects.toMatchObject({
          response: { code: 'MEDIA_NOT_READY' },
        });
      }
      prisma.mediaAsset.findUnique.mockResolvedValue(ready());
      await expect(svc.assertAvatarAsset(OWNER, 'a1')).resolves.toBeUndefined();
    });

    it('builds the stored link on the public API origin', () => {
      expect(svc.avatarUrl('a1')).toBe(`${API}/api/media/a1/avatar`);
    });

    it('points the link at the thumbnail', async () => {
      prisma.mediaAsset.findUnique.mockResolvedValue(ready());
      expect(await svc.avatarTarget('a1')).toBe(
        `${API}/api/files/k/thumb.webp`,
      );
    });

    it.each([
      ['a missing asset', null],
      ['a rejected image', ready({ status: 'REJECTED' })],
      ['an image still processing', ready({ status: 'PROCESSING' })],
      ['audio', ready({ kind: 'AUDIO', variants: { aac: 'k/a.m4a' } })],
      ['an image without a thumbnail', ready({ variants: { '800': 'k' } })],
    ])('has no link target for %s', async (_label, row) => {
      prisma.mediaAsset.findUnique.mockResolvedValue(row);
      await expect(svc.avatarTarget('a1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('points a cover link at the 800 px image, and only for a READY image', async () => {
      prisma.mediaAsset.findUnique.mockResolvedValue(ready());
      expect(await svc.coverTarget('a1')).toBe(`${API}/api/files/k/800.webp`);
      prisma.mediaAsset.findUnique.mockResolvedValue(
        ready({ variants: { thumb: 'k/thumb.webp' } }),
      );
      await expect(svc.coverTarget('a1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('has no link target without storage', async () => {
      prisma.mediaAsset.findUnique.mockResolvedValue(ready());
      await expect(
        make({ NODE_ENV: 'production' }).avatarTarget('a1'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('createFromBuffer', () => {
    it.each([
      ['AUDIO', 'audio/mp4', 'm4a', (k: string) => ({ aac: k })],
      ['AUDIO', 'audio/mpeg', 'mp3', (k: string) => ({ aac: k })],
      [
        'IMAGE',
        'image/webp',
        'webp',
        (k: string) => ({ '1600': k, '800': k, thumb: k }),
      ],
    ] as const)('stores %s %s as READY', async (kind, mime, ext, variants) => {
      prisma.mediaAsset.create.mockImplementation(({ data }: any) =>
        Promise.resolve(data),
      );
      const row = await svc.createFromBuffer(
        OWNER,
        kind,
        Buffer.from('abc'),
        mime,
        {
          durationMs: 5,
        },
      );
      expect(row.s3Key).toMatch(
        new RegExp(`^generated/${OWNER}/[0-9a-f-]+/original\\.${ext}$`),
      );
      expect(row).toMatchObject({
        status: 'READY',
        bytes: 3,
        durationMs: 5,
        variants: variants(row.s3Key),
      });
      expect(await svc.storage!.head(row.s3Key)).toEqual({ size: 3 });
    });
  });

  describe('manifestFor', () => {
    it('lists every media ref, MISSING when the asset is gone', async () => {
      prisma.mediaAsset.findMany.mockResolvedValue([
        asset({
          id: 'img',
          status: 'READY',
          variants: { '800': 'k/800.webp' },
        }),
        asset({
          id: 'aud',
          kind: 'AUDIO',
          status: 'READY',
          variants: { aac: 'k/a.m4a' },
        }),
        asset({ id: 'pend', status: 'PROCESSING' }),
      ]);
      const out = await svc.manifestFor({
        media: [
          { id: 'm1', assetId: 'img', kind: 'image' },
          { id: 'm2', assetId: 'aud', kind: 'audio' },
          { id: 'm3', assetId: 'pend', kind: 'image' },
          { id: 'm4', assetId: 'gone', kind: 'image' },
        ],
      } as never);
      expect(out.map((e) => [e.id, e.status, e.url])).toEqual([
        ['m1', 'READY', `${API}/api/files/k/800.webp`],
        ['m2', 'READY', `${API}/api/files/k/a.m4a`],
        ['m3', 'PROCESSING', null],
        ['m4', 'MISSING', null],
      ]);
    });

    it('carries the credit a licence asks for, never the generated-audio markers', async () => {
      prisma.mediaAsset.findMany.mockResolvedValue([
        asset({
          id: 'cc',
          status: 'READY',
          variants: { '800': 'k/800.webp' },
          attribution: 'Jane, CC BY-SA 4.0, Wikimedia Commons',
        }),
        asset({
          id: 'tts',
          kind: 'AUDIO',
          status: 'READY',
          attribution: 'tts',
        }),
        asset({ id: 'plain', status: 'READY' }),
      ]);
      const out = await svc.manifestFor({
        media: [
          { id: 'a', assetId: 'cc', kind: 'image' },
          { id: 'b', assetId: 'tts', kind: 'audio' },
          { id: 'c', assetId: 'plain', kind: 'image' },
          { id: 'd', assetId: 'gone', kind: 'image' },
        ],
      } as never);
      expect(out.map((e) => e.attribution)).toEqual([
        'Jane, CC BY-SA 4.0, Wikimedia Commons',
        null,
        null,
        null,
      ]);
    });

    it('is empty for a document without media', async () => {
      expect(await svc.manifestFor({} as never)).toEqual([]);
      expect(prisma.mediaAsset.findMany).not.toHaveBeenCalled();
    });
  });
});
