import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'fs/promises';
import { dirname, resolve, sep } from 'path';

export interface UploadTarget {
  url: string;
  method: 'PUT';
  headers: Record<string, string>;
}

export interface StorageDriver {
  readonly kind: 'local' | 's3';
  init(): Promise<void>;
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  head(key: string): Promise<{ size: number } | null>;
  delete(key: string): Promise<void>;
  publicUrl(key: string, expiresInSec: number): Promise<string>;
  uploadUrl(
    key: string,
    contentType: string,
    bytes: number,
    expiresInSec: number,
  ): Promise<UploadTarget>;
}

export interface S3Config {
  bucket: string;
  region: string;
  endpoint?: string;
  forcePathStyle: boolean;
  /** Static keys; without them the SDK's default provider chain (task role) is used. */
  accessKeyId?: string;
  secretAccessKey?: string;
  publicUrl?: string;
  createBucket: boolean;
}

/** How many signed links are kept for reuse; the oldest goes first. */
const MAX_KEPT_LINKS = 20_000;

export class S3Driver implements StorageDriver {
  readonly kind = 's3' as const;
  private readonly client: S3Client;
  /** Signed links by key, given out again while at least half their life is left. */
  private readonly links = new Map<
    string,
    { url: string; reuseUntil: number }
  >();

  constructor(private readonly cfg: S3Config) {
    this.client = new S3Client({
      region: cfg.region,
      endpoint: cfg.endpoint,
      forcePathStyle: cfg.forcePathStyle,
      ...(cfg.accessKeyId &&
        cfg.secretAccessKey && {
          credentials: {
            accessKeyId: cfg.accessKeyId,
            secretAccessKey: cfg.secretAccessKey,
          },
        }),
    });
  }

  async init() {
    if (!this.cfg.createBucket) return;
    try {
      await this.client.send(
        new HeadBucketCommand({ Bucket: this.cfg.bucket }),
      );
    } catch {
      await this.client.send(
        new CreateBucketCommand({ Bucket: this.cfg.bucket }),
      );
    }
  }

  async put(key: string, body: Buffer, contentType: string) {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.cfg.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        CacheControl: 'public, max-age=31536000, immutable',
      }),
    );
  }

  async get(key: string) {
    const res = await this.client.send(
      new GetObjectCommand({ Bucket: this.cfg.bucket, Key: key }),
    );
    return Buffer.from(await res.Body!.transformToByteArray());
  }

  async head(key: string) {
    try {
      const res = await this.client.send(
        new HeadObjectCommand({ Bucket: this.cfg.bucket, Key: key }),
      );
      return { size: res.ContentLength ?? 0 };
    } catch {
      return null;
    }
  }

  async delete(key: string) {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.cfg.bucket, Key: key }),
    );
  }

  /**
   * A link to the file. A signed one is a different address every time it is made, and an app
   * keeps a picture by its address: the same link is given out again for half its life, so a
   * picture seen a minute ago is not downloaded again.
   */
  async publicUrl(key: string, expiresInSec: number) {
    if (this.cfg.publicUrl)
      return `${this.cfg.publicUrl.replace(/\/$/, '')}/${key}`;
    const id = `${expiresInSec}:${key}`;
    const kept = this.links.get(id);
    if (kept && kept.reuseUntil > Date.now()) return kept.url;
    const url = await getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: this.cfg.bucket, Key: key }),
      { expiresIn: expiresInSec },
    );
    const life = await this.linkLifeMs(expiresInSec);
    this.links.delete(id);
    if (life > 0) {
      this.links.set(id, { url, reuseUntil: Date.now() + life / 2 });
      if (this.links.size > MAX_KEPT_LINKS)
        this.links.delete(this.links.keys().next().value as string);
    }
    return url;
  }

  /** A link dies with the credentials that signed it, when those run out first (a task role). */
  private async linkLifeMs(expiresInSec: number): Promise<number> {
    const life = expiresInSec * 1000;
    const { expiration } = await this.client.config.credentials();
    return expiration
      ? Math.min(life, expiration.getTime() - Date.now())
      : life;
  }

  async uploadUrl(
    key: string,
    contentType: string,
    bytes: number,
    expiresInSec: number,
  ): Promise<UploadTarget> {
    const url = await getSignedUrl(
      this.client,
      new PutObjectCommand({
        Bucket: this.cfg.bucket,
        Key: key,
        ContentType: contentType,
        ContentLength: bytes,
      }),
      { expiresIn: expiresInSec },
    );
    return { url, method: 'PUT', headers: { 'content-type': contentType } };
  }
}

/**
 * Local-disk storage for development and CI. Files live under `dir`; uploads
 * are PUT to this API's own `/api/files/upload/:token` endpoint with an
 * HMAC-signed token, so clients use exactly the same flow as with S3.
 */
export class LocalDriver implements StorageDriver {
  readonly kind = 'local' as const;
  private readonly secret: string;

  constructor(
    private readonly dir: string,
    private readonly apiPublicUrl: string,
    secret?: string,
  ) {
    this.secret = secret || randomBytes(32).toString('hex');
  }

  async init() {
    await mkdir(this.dir, { recursive: true });
  }

  private path(key: string): string {
    const root = resolve(this.dir);
    const p = resolve(root, key);
    if (!p.startsWith(root + sep)) throw new Error('invalid key');
    return p;
  }

  async put(key: string, body: Buffer, _contentType: string) {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, body);
  }

  get(key: string) {
    return readFile(this.path(key));
  }

  async head(key: string) {
    try {
      const s = await stat(this.path(key));
      return { size: s.size };
    } catch {
      return null;
    }
  }

  async delete(key: string) {
    await rm(this.path(key), { force: true });
  }

  publicUrl(key: string) {
    return Promise.resolve(`${this.apiPublicUrl}/api/files/${key}`);
  }

  uploadUrl(
    key: string,
    contentType: string,
    bytes: number,
    expiresInSec: number,
  ): Promise<UploadTarget> {
    const exp = Date.now() + expiresInSec * 1000;
    const payload = Buffer.from(
      JSON.stringify({ key, contentType, bytes, exp }),
    ).toString('base64url');
    const sig = createHmac('sha256', this.secret)
      .update(payload)
      .digest('base64url');
    return Promise.resolve({
      url: `${this.apiPublicUrl}/api/files/upload/${payload}.${sig}`,
      method: 'PUT',
      headers: { 'content-type': contentType },
    });
  }

  /** Verifies an upload token; returns the key and limits or null. */
  verifyUploadToken(
    token: string,
  ): { key: string; contentType: string; bytes: number } | null {
    const [payload, sig] = token.split('.');
    if (!payload || !sig) return null;
    const expected = createHmac('sha256', this.secret)
      .update(payload)
      .digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    const data = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8'),
    ) as { key: string; contentType: string; bytes: number; exp: number };
    if (data.exp < Date.now()) return null;
    return data;
  }
}

/** One setting by name: `ConfigService.get` in the API, `process.env` in scripts. */
export type SettingReader = (key: string) => unknown;

/**
 * The storage this deployment uses, from its settings. The API and the seed
 * both take it from here, so a seeded file lands where the API serves it.
 */
export function storageFromSettings(get: SettingReader): StorageDriver | null {
  const str = (key: string, fallback = ''): string => {
    const v = get(key);
    if (typeof v === 'string') return v === '' ? fallback : v;
    return typeof v === 'number' || typeof v === 'boolean'
      ? String(v)
      : fallback;
  };
  const driver = str('MEDIA_DRIVER', 'auto');
  const bucket = str('S3_BUCKET');
  const accessKeyId = str('S3_ACCESS_KEY_ID');
  const secretAccessKey = str('S3_SECRET_ACCESS_KEY');
  const production = str('NODE_ENV') === 'production';
  // Without static keys the SDK takes the task role's credentials, so a bucket
  // is enough in production or when S3 is asked for by name.
  const hasKeys = !!accessKeyId && !!secretAccessKey;
  const s3Ready = !!bucket && (hasKeys || driver === 's3' || production);
  if ((driver === 's3' || driver === 'auto') && s3Ready) {
    const endpoint = str('S3_ENDPOINT') || undefined;
    const pathStyle = get('S3_FORCE_PATH_STYLE');
    return new S3Driver({
      bucket,
      region: str('S3_REGION', 'us-east-1'),
      endpoint,
      forcePathStyle:
        typeof pathStyle === 'boolean'
          ? pathStyle
          : pathStyle === undefined || pathStyle === ''
            ? !!endpoint
            : pathStyle === 'true',
      ...(hasKeys && { accessKeyId, secretAccessKey }),
      publicUrl: str('MEDIA_PUBLIC_URL') || undefined,
      createBucket: !production,
    });
  }
  if (driver !== 's3' && !production) {
    return new LocalDriver(
      str('LOCAL_MEDIA_DIR', '.data/media'),
      str('API_PUBLIC_URL', 'http://localhost:3100').replace(/\/$/, ''),
      str('IDENTITY_HASH_PEPPER') || undefined,
    );
  }
  return null;
}
