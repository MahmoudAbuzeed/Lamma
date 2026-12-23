import type { S3Client } from '@aws-sdk/client-s3';
import { createHmac } from 'crypto';
import { mkdtempSync, rmSync, statSync } from 'fs';
import { readFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { LocalDriver, S3Driver, storageFromSettings } from './storage';

const API = 'http://api.test';

function tokenOf(url: string): string {
  return url.slice(`${API}/api/files/upload/`.length);
}

function sign(payload: object, secret: string): string {
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', secret).update(p).digest('base64url');
  return `${p}.${sig}`;
}

describe('LocalDriver', () => {
  let parent: string;
  let root: string;
  let driver: LocalDriver;

  beforeEach(async () => {
    parent = mkdtempSync(join(tmpdir(), 'lamma-storage-'));
    root = join(parent, 'media');
    driver = new LocalDriver(root, API, 'secret-1');
    await driver.init();
  });
  afterEach(() => rmSync(parent, { recursive: true, force: true }));

  it('init creates the root directory', () => {
    expect(statSync(root).isDirectory()).toBe(true);
  });

  it('round-trips put, head, get and delete', async () => {
    const body = Buffer.from('hello');
    await driver.put('uploads/u1/a/original.png', body, 'image/png');
    expect(await driver.head('uploads/u1/a/original.png')).toEqual({
      size: 5,
    });
    expect(await driver.get('uploads/u1/a/original.png')).toEqual(body);
    expect(
      await readFile(join(root, 'uploads/u1/a/original.png'), 'utf8'),
    ).toBe('hello');
    await driver.delete('uploads/u1/a/original.png');
    expect(await driver.head('uploads/u1/a/original.png')).toBeNull();
  });

  it('head returns null and delete is a no-op for a missing key', async () => {
    expect(await driver.head('nope/missing.png')).toBeNull();
    await expect(driver.delete('nope/missing.png')).resolves.toBeUndefined();
  });

  it('publicUrl points at the files route', async () => {
    expect(await driver.publicUrl('a/b.webp')).toBe(
      `${API}/api/files/a/b.webp`,
    );
  });

  describe('path check', () => {
    it.each([
      ['parent traversal', '../outside.txt'],
      ['deep traversal', 'a/../../outside.txt'],
      ['absolute path', '/etc/passwd'],
      ['sibling directory sharing the root prefix', '../media-evil/x.txt'],
      ['sibling via nested traversal', 'a/../../media-evil/x.txt'],
      ['the root itself', '.'],
    ])('rejects %s', async (_label, key) => {
      await expect(
        driver.put(key, Buffer.from('x'), 'text/plain'),
      ).rejects.toThrow('invalid key');
      await expect(
        Promise.resolve().then(() => driver.get(key)),
      ).rejects.toThrow('invalid key');
      await expect(driver.delete(key)).rejects.toThrow('invalid key');
      expect(await driver.head(key)).toBeNull();
    });

    it('never writes into a sibling directory', async () => {
      await driver
        .put('../media-evil/x.txt', Buffer.from('x'), 'text/plain')
        .catch(() => undefined);
      expect(() => statSync(join(parent, 'media-evil', 'x.txt'))).toThrow();
    });

    it('accepts keys that normalise to a path inside the root', async () => {
      await driver.put('a/../b/c.txt', Buffer.from('ok'), 'text/plain');
      expect(await driver.head('b/c.txt')).toEqual({ size: 2 });
    });
  });

  describe('upload tokens', () => {
    it('issues a PUT target that verifies back to the key and limits', async () => {
      const target = await driver.uploadUrl(
        'k/original.png',
        'image/png',
        42,
        60,
      );
      expect(target.method).toBe('PUT');
      expect(target.headers).toEqual({ 'content-type': 'image/png' });
      expect(target.url.startsWith(`${API}/api/files/upload/`)).toBe(true);
      expect(driver.verifyUploadToken(tokenOf(target.url))).toMatchObject({
        key: 'k/original.png',
        contentType: 'image/png',
        bytes: 42,
      });
    });

    it('rejects a token with a tampered payload', async () => {
      const target = await driver.uploadUrl('k/a.png', 'image/png', 42, 60);
      const [, sig] = tokenOf(target.url).split('.');
      const forged = Buffer.from(
        JSON.stringify({
          key: '../evil',
          contentType: 'image/png',
          bytes: 1e9,
          exp: Date.now() + 60_000,
        }),
      ).toString('base64url');
      expect(driver.verifyUploadToken(`${forged}.${sig}`)).toBeNull();
    });

    it('rejects a token with a tampered signature', async () => {
      const target = await driver.uploadUrl('k/a.png', 'image/png', 42, 60);
      const token = tokenOf(target.url);
      const flipped = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A');
      expect(driver.verifyUploadToken(flipped)).toBeNull();
    });

    it.each(['', 'nodot', '.sigonly', 'payloadonly.'])(
      'rejects the malformed token %j',
      (token) => {
        expect(driver.verifyUploadToken(token)).toBeNull();
      },
    );

    it('rejects a token signed with another secret', async () => {
      const other = new LocalDriver(root, API, 'secret-2');
      const target = await other.uploadUrl('k/a.png', 'image/png', 1, 60);
      expect(driver.verifyUploadToken(tokenOf(target.url))).toBeNull();
    });

    it('generates a random secret when none is configured', async () => {
      const a = new LocalDriver(root, API);
      const b = new LocalDriver(root, API);
      const target = await a.uploadUrl('k/a.png', 'image/png', 1, 60);
      expect(a.verifyUploadToken(tokenOf(target.url))).not.toBeNull();
      expect(b.verifyUploadToken(tokenOf(target.url))).toBeNull();
    });

    it('rejects an expired token', () => {
      const token = sign(
        {
          key: 'k/a.png',
          contentType: 'image/png',
          bytes: 1,
          exp: Date.now() - 1,
        },
        'secret-1',
      );
      expect(driver.verifyUploadToken(token)).toBeNull();
    });

    it('expires after the requested lifetime', async () => {
      const now = Date.now();
      const spy = jest.spyOn(Date, 'now').mockReturnValue(now);
      try {
        const target = await driver.uploadUrl('k/a.png', 'image/png', 1, 10);
        spy.mockReturnValue(now + 9_999);
        expect(driver.verifyUploadToken(tokenOf(target.url))).not.toBeNull();
        spy.mockReturnValue(now + 10_001);
        expect(driver.verifyUploadToken(tokenOf(target.url))).toBeNull();
      } finally {
        spy.mockRestore();
      }
    });
  });
});

describe('S3Driver', () => {
  const cfg = {
    bucket: 'b',
    region: 'us-east-1',
    endpoint: 'http://127.0.0.1:9',
    forcePathStyle: true,
    accessKeyId: 'AKIA',
    secretAccessKey: 'secret',
    createBucket: false,
  };

  it('uses the CDN base for public URLs when configured', async () => {
    const s3 = new S3Driver({ ...cfg, publicUrl: 'https://cdn.test/' });
    expect(await s3.publicUrl('a/b.webp', 60)).toBe(
      'https://cdn.test/a/b.webp',
    );
  });

  it('presigns GETs when no CDN is configured', async () => {
    const s3 = new S3Driver(cfg);
    const url = await s3.publicUrl('a/b.webp', 60);
    expect(url).toContain('/b/a/b.webp');
    expect(url).toContain('X-Amz-Signature=');
    expect(url).toContain('X-Amz-Expires=60');
  });

  it('gives the same signed link again for half its life, then a new one', async () => {
    const s3 = new S3Driver(cfg);
    const now = Date.now();
    jest.useFakeTimers({ now, doNotFake: ['nextTick', 'setImmediate'] });
    try {
      const first = await s3.publicUrl('a/b.webp', 60);
      jest.setSystemTime(now + 29_000);
      expect(await s3.publicUrl('a/b.webp', 60)).toBe(first);
      expect(await s3.publicUrl('a/c.webp', 60)).not.toBe(first);
      jest.setSystemTime(now + 31_000);
      expect(await s3.publicUrl('a/b.webp', 60)).not.toBe(first);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps no link past the credentials that signed it', async () => {
    const s3 = new S3Driver(cfg);
    const now = Date.now();
    jest.useFakeTimers({ now, doNotFake: ['nextTick', 'setImmediate'] });
    try {
      // A task role's credentials with 20 s left: the link lives 20 s, so it is reused for 10.
      const client = (s3 as unknown as { client: S3Client }).client;
      client.config.credentials = () =>
        Promise.resolve({
          accessKeyId: 'ASIA',
          secretAccessKey: 'secret',
          sessionToken: 'token',
          expiration: new Date(now + 20_000),
        });
      const first = await s3.publicUrl('a/b.webp', 3600);
      jest.setSystemTime(now + 9_000);
      expect(await s3.publicUrl('a/b.webp', 3600)).toBe(first);
      jest.setSystemTime(now + 11_000);
      expect(await s3.publicUrl('a/b.webp', 3600)).not.toBe(first);
    } finally {
      jest.useRealTimers();
    }
  });

  it('presigns a PUT with the content type header', async () => {
    const s3 = new S3Driver(cfg);
    const target = await s3.uploadUrl('k/a.png', 'image/png', 10, 900);
    expect(target.method).toBe('PUT');
    expect(target.headers).toEqual({ 'content-type': 'image/png' });
    expect(target.url).toContain('/b/k/a.png');
    expect(target.url).toContain('X-Amz-Expires=900');
  });

  it('init skips bucket creation when disabled', async () => {
    const s3 = new S3Driver(cfg);
    await expect(s3.init()).resolves.toBeUndefined();
  });
});

describe('storageFromSettings', () => {
  const from = (settings: Record<string, unknown>) =>
    storageFromSettings((key) => settings[key]);

  it('uses the local disk in development', () => {
    expect(from({ NODE_ENV: 'development' })?.kind).toBe('local');
  });

  it('uses S3 when a bucket and keys are set', () => {
    expect(
      from({ S3_BUCKET: 'b', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's' })
        ?.kind,
    ).toBe('s3');
  });

  it('takes the task role in production: a bucket is enough', () => {
    expect(from({ NODE_ENV: 'production', S3_BUCKET: 'b' })?.kind).toBe('s3');
  });

  it('has no storage in production without a bucket', () => {
    expect(from({ NODE_ENV: 'production' })).toBeNull();
  });

  it('never falls back to disk when S3 is asked for by name', () => {
    expect(from({ MEDIA_DRIVER: 's3' })).toBeNull();
  });

  it('reads the path style as a boolean or as text', () => {
    for (const style of [true, 'true']) {
      const driver = from({
        S3_BUCKET: 'b',
        S3_ACCESS_KEY_ID: 'k',
        S3_SECRET_ACCESS_KEY: 's',
        S3_FORCE_PATH_STYLE: style,
      });
      expect(driver?.kind).toBe('s3');
    }
  });
});
