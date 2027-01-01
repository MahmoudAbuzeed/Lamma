import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MediaAsset, MediaKind } from '@prisma/client';
import { Job } from 'bullmq';
import { randomUUID } from 'crypto';
import ffmpeg from 'fluent-ffmpeg';
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import sharp from 'sharp';
import { PrismaService } from '../prisma/prisma.service';
import { AiService, AiImage } from '../ai/ai.service';
import { QueueService } from '../queue/queue.service';
import { QUEUES } from '../queue/queue.constants';
import type { QuizDocument } from '../quiz/quiz-document';
import {
  AUDIO_MIMES,
  CompleteDto,
  IMAGE_MIMES,
  PresignDto,
  VIDEO_MIMES,
} from './dto/media.dto';
import { StorageDriver, storageFromSettings } from './storage';
import { coded, t } from '../i18n';

const MODERATION_SYSTEM = `You moderate images uploaded to a trivia app used by teens and families in Egypt and the Gulf. Reply with JSON only: {"safe":true|false,"categories":["nudity"|"sexual"|"violence"|"gore"|"hate"|"drugs"|"weapons"|"self_harm"|"policy"|"other"],"tags":["3-6 short descriptive tags"],"reason":"one line"}. "safe" is false for sexual content or nudity, graphic violence or gore, hateful symbols, drug use or self-harm. Film and series stills, sports, logos, maps, food, animals, places and ordinary people are safe. "safe" is also false, with the category "policy", for the flag of Israel, a map or a sign that carries its name, a depiction of a god or an idol, and a picture of another religion's worship or of its feasts (a Christmas tree, a nativity scene); a building alone (a church, a cathedral, a temple seen as a landmark) is safe, and so is the land's map labelled Palestine.`;

const MAX_BYTES: Record<MediaKind, number> = {
  IMAGE: 10 * 1024 * 1024,
  AUDIO: 20 * 1024 * 1024,
  VIDEO: 50 * 1024 * 1024,
  SVG_MAP: 2 * 1024 * 1024,
};
const AUDIO_CAP_MS = 15_000;
const IMAGE_TIERS = [1600, 800] as const;
const THUMB = 200;
/** A picture's link: two hours, given out again for the first of them (`S3Driver.publicUrl`). */
const LINK_TTL_SEC = 7200;

export interface ProcessJob {
  assetId: string;
  startMs?: number;
  endMs?: number;
}

export interface MediaUrls {
  original?: string;
  variants: Record<string, string>;
}

export interface PreloadEntry {
  id: string;
  assetId: string;
  kind: 'image' | 'audio' | 'video';
  status: string;
  url: string | null;
  variants: Record<string, string>;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  /** The credit the licence asks for, shown with the picture; null when none. */
  attribution: string | null;
}

/**
 * The asset's credit for players. `tts` and `host` mark generated audio, not a
 * credit to show.
 */
export function creditOf(attribution: string | null): string | null {
  if (!attribution || attribution === 'tts' || attribution === 'host')
    return null;
  return attribution;
}

@Injectable()
export class MediaService implements OnModuleInit {
  private readonly logger = new Logger(MediaService.name);
  readonly storage: StorageDriver | null;
  private readonly apiPublicUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly ai: AiService,
    config: ConfigService,
  ) {
    this.apiPublicUrl = (
      config.get<string>('API_PUBLIC_URL') || 'http://localhost:3100'
    ).replace(/\/$/, '');
    this.storage = storageFromSettings((key) => config.get(key));
  }

  async onModuleInit() {
    if (!this.storage) {
      this.logger.warn('No media storage configured: uploads are disabled');
      return;
    }
    try {
      await this.storage.init();
      this.logger.log(`media storage: ${this.storage.kind}`);
    } catch (err) {
      this.logger.warn(`media storage init failed: ${(err as Error).message}`);
    }
    this.queues.worker<ProcessJob>(QUEUES.MEDIA, (job) => this.process(job), {
      concurrency: 2,
    });
  }

  isConfigured(): boolean {
    return !!this.storage;
  }

  private assertConfigured(): StorageDriver {
    if (!this.storage)
      throw new BadRequestException({
        message: 'Media storage is not configured',
        code: 'MEDIA_UNAVAILABLE',
      });
    return this.storage;
  }

  // ─── Upload ───────────────────────────────────────────────────────

  async presign(userId: string, dto: PresignDto) {
    const storage = this.assertConfigured();
    const allowed =
      dto.kind === 'IMAGE'
        ? IMAGE_MIMES
        : dto.kind === 'AUDIO'
          ? AUDIO_MIMES
          : VIDEO_MIMES;
    if (!allowed.includes(dto.mime))
      throw new BadRequestException(
        coded('UNSUPPORTED_MIME', {
          kind: dto.kind.toLowerCase(),
          mime: dto.mime,
        }),
      );
    if (dto.bytes > MAX_BYTES[dto.kind])
      throw new BadRequestException(
        coded('FILE_TOO_LARGE', {
          maxMb: Math.round(MAX_BYTES[dto.kind] / 1024 / 1024),
        }),
      );
    const id = randomUUID();
    const ext = dto.mime
      .split('/')[1]
      .replace('x-m4a', 'm4a')
      .replace('mpeg', 'mp3');
    const s3Key = `uploads/${userId}/${id}/original.${ext}`;
    await this.prisma.mediaAsset.create({
      data: {
        id,
        ownerId: userId,
        kind: dto.kind,
        s3Key,
        mime: dto.mime,
        bytes: dto.bytes,
        attribution: dto.attribution,
        status: 'PENDING',
      },
    });
    const target = await storage.uploadUrl(s3Key, dto.mime, dto.bytes, 900);
    return {
      assetId: id,
      uploadUrl: target.url,
      method: target.method,
      headers: target.headers,
      expiresInSec: 900,
    };
  }

  async complete(userId: string, id: string, dto: CompleteDto) {
    const storage = this.assertConfigured();
    const asset = await this.owned(userId, id);
    if (asset.status !== 'PENDING') return this.view(asset);
    const head = await storage.head(asset.s3Key);
    if (!head)
      throw new BadRequestException({
        message: 'Upload not found; PUT the file to uploadUrl first',
        code: 'UPLOAD_MISSING',
      });
    if (head.size > MAX_BYTES[asset.kind])
      throw new BadRequestException(
        coded('FILE_TOO_LARGE', {
          maxMb: Math.round(MAX_BYTES[asset.kind] / 1024 / 1024),
        }),
      );
    const updated = await this.prisma.mediaAsset.update({
      where: { id },
      data: { status: 'PROCESSING' },
    });
    await this.queues.add<ProcessJob>(
      QUEUES.MEDIA,
      'process',
      { assetId: id, startMs: dto.startMs, endMs: dto.endMs },
      { jobId: `media-${id}` },
    );
    return this.view(updated);
  }

  // ─── Processing (worker) ──────────────────────────────────────────

  async process(job: Job<ProcessJob>): Promise<void> {
    const asset = await this.prisma.mediaAsset.findUnique({
      where: { id: job.data.assetId },
    });
    if (!asset || !this.storage) return;
    try {
      const original = await this.download(asset.s3Key);
      const base = asset.s3Key.replace(/\/original\.[a-z0-9]+$/, '');
      if (asset.kind === 'IMAGE') {
        await this.processImage(asset, original, base);
      } else if (asset.kind === 'AUDIO') {
        await this.processAudio(asset, original, base, job.data);
      } else {
        await this.prisma.mediaAsset.update({
          where: { id: asset.id },
          data: { status: 'REJECTED', error: 'Video prompts arrive in v1.1' },
        });
      }
    } catch (err) {
      this.logger.error(`media ${asset.id} failed: ${(err as Error).message}`);
      await this.prisma.mediaAsset.update({
        where: { id: asset.id },
        data: { status: 'FAILED', error: (err as Error).message.slice(0, 500) },
      });
      throw err;
    }
  }

  private async processImage(
    asset: MediaAsset,
    original: Buffer,
    base: string,
  ) {
    const image = sharp(original, { failOn: 'none' }).rotate();
    const meta = await image.metadata();
    const variants: Record<string, string> = {};
    for (const tier of IMAGE_TIERS) {
      const key = `${base}/${tier}.webp`;
      const buf = await sharp(original)
        .rotate()
        .resize({
          width: tier,
          height: tier,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .webp({ quality: 82 })
        .toBuffer();
      await this.upload(key, buf, 'image/webp');
      variants[String(tier)] = key;
    }
    const thumbKey = `${base}/thumb.webp`;
    const thumb = await sharp(original)
      .rotate()
      .resize({ width: THUMB, height: THUMB, fit: 'cover' })
      .webp({ quality: 70 })
      .toBuffer();
    await this.upload(thumbKey, thumb, 'image/webp');
    variants.thumb = thumbKey;
    const phash = await this.averageHash(original);
    const moderation = await this.moderateImage(original);
    await this.prisma.mediaAsset.update({
      where: { id: asset.id },
      data: {
        status: moderation.status === 'rejected' ? 'REJECTED' : 'READY',
        width: meta.width ?? null,
        height: meta.height ?? null,
        variants,
        phash,
        moderation,
        ...(moderation.status === 'rejected' && {
          error: `Rejected by moderation: ${moderation.reason ?? ''}`.trim(),
        }),
      },
    });
  }

  /** Downscaled copy of an image for Claude vision (creator helpers). */
  async imageForVision(userId: string, mediaId: string): Promise<AiImage> {
    const asset = await this.owned(userId, mediaId);
    if (asset.kind !== 'IMAGE' || !this.storage)
      throw new BadRequestException(coded('NOT_AN_IMAGE'));
    const original = await this.download(asset.s3Key);
    return this.visionImage(original);
  }

  private async visionImage(original: Buffer): Promise<AiImage> {
    const buf = await sharp(original, { failOn: 'none' })
      .rotate()
      .resize({
        width: 1024,
        height: 1024,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 80 })
      .toBuffer();
    return { base64: buf.toString('base64'), mediaType: 'image/webp' };
  }

  /**
   * AI pass over every uploaded image. Unsafe content marks the asset REJECTED;
   * when the AI is off or fails the asset still goes live as "skipped".
   */
  private async moderateImage(original: Buffer): Promise<{
    status: 'ok' | 'rejected' | 'skipped';
    categories?: string[];
    tags?: string[];
    reason?: string;
  }> {
    if (!this.ai.isAvailable()) return { status: 'skipped' };
    try {
      const image = await this.visionImage(original);
      const { data } = await this.ai.generateJson<{
        safe: boolean;
        categories?: string[];
        tags?: string[];
        reason?: string;
      }>({
        system: MODERATION_SYSTEM,
        purpose: 'image_moderation',
        user: 'Moderate this image.',
        tier: 'light',
        maxTokens: 300,
        temperature: 0,
        images: [image],
      });
      return {
        status: data.safe === false ? 'rejected' : 'ok',
        categories: Array.isArray(data.categories)
          ? data.categories.slice(0, 5)
          : [],
        tags: Array.isArray(data.tags) ? data.tags.slice(0, 8) : [],
        reason: data.reason?.slice(0, 200),
      };
    } catch (err) {
      this.logger.warn(`image moderation skipped: ${(err as Error).message}`);
      return { status: 'skipped' };
    }
  }

  /** 8x8 grayscale average hash, hex; near-duplicates differ in few bits. */
  private async averageHash(buf: Buffer): Promise<string> {
    const pixels = await sharp(buf)
      .rotate()
      .grayscale()
      .resize(8, 8, { fit: 'fill' })
      .raw()
      .toBuffer();
    const avg = pixels.reduce((s, p) => s + p, 0) / pixels.length;
    let bits = '';
    for (const p of pixels) bits += p > avg ? '1' : '0';
    return BigInt(`0b${bits}`).toString(16).padStart(16, '0');
  }

  private async processAudio(
    asset: MediaAsset,
    original: Buffer,
    base: string,
    job: ProcessJob,
  ) {
    const dir = await mkdtemp(join(tmpdir(), 'lamma-audio-'));
    try {
      const inPath = join(dir, 'in');
      const outPath = join(dir, 'out.m4a');
      await writeFile(inPath, original);
      const totalMs = await this.probeDurationMs(inPath);
      const start = Math.max(0, job.startMs ?? 0);
      const requestedEnd = job.endMs ?? totalMs;
      const end = Math.min(
        requestedEnd,
        start + AUDIO_CAP_MS,
        totalMs || start + AUDIO_CAP_MS,
      );
      const durationSec = Math.max(0.5, (end - start) / 1000);
      await new Promise<void>((resolve, reject) => {
        ffmpeg(inPath)
          .setStartTime(start / 1000)
          .duration(durationSec)
          .audioCodec('aac')
          .audioBitrate('64k')
          .audioChannels(1)
          .audioFilters('loudnorm=I=-16:TP=-1.5:LRA=11')
          .noVideo()
          .outputOptions(['-movflags', '+faststart'])
          .on('end', () => resolve())
          .on('error', (err: Error) => reject(err))
          .save(outPath);
      });
      const out = await readFile(outPath);
      const key = `${base}/audio.m4a`;
      await this.upload(key, out, 'audio/mp4');
      await this.prisma.mediaAsset.update({
        where: { id: asset.id },
        data: {
          status: 'READY',
          durationMs: Math.round(durationSec * 1000),
          variants: { aac: key },
        },
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private probeDurationMs(path: string): Promise<number> {
    return new Promise((resolve) => {
      ffmpeg.ffprobe(path, (err, data) => {
        if (err || !data?.format?.duration) return resolve(0);
        resolve(Math.round(Number(data.format.duration) * 1000));
      });
    });
  }

  // ─── Storage helpers ──────────────────────────────────────────────

  private download(key: string): Promise<Buffer> {
    return this.assertConfigured().get(key);
  }

  async upload(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.assertConfigured().put(key, body, contentType);
  }

  /** Server-side created asset (TTS renders, generated images). */
  async createFromBuffer(
    ownerId: string,
    kind: MediaKind,
    body: Buffer,
    mime: string,
    extra: Partial<
      Pick<MediaAsset, 'durationMs' | 'width' | 'height' | 'attribution'>
    > = {},
  ) {
    const id = randomUUID();
    const ext =
      mime === 'audio/mp4'
        ? 'm4a'
        : mime === 'audio/mpeg'
          ? 'mp3'
          : mime.split('/')[1];
    const key = `generated/${ownerId}/${id}/original.${ext}`;
    await this.upload(key, body, mime);
    const variants =
      kind === 'AUDIO' ? { aac: key } : { '1600': key, '800': key, thumb: key };
    return this.prisma.mediaAsset.create({
      data: {
        id,
        ownerId,
        kind,
        s3Key: key,
        mime,
        bytes: body.length,
        status: 'READY',
        variants,
        ...extra,
      },
    });
  }

  async urlFor(key: string, expiresInSec = LINK_TTL_SEC): Promise<string> {
    if (!this.storage) return '';
    return this.storage.publicUrl(key, expiresInSec);
  }

  async urlsFor(asset: MediaAsset): Promise<MediaUrls> {
    const variants: Record<string, string> = {};
    const v = (asset.variants ?? {}) as Record<string, string>;
    for (const [name, key] of Object.entries(v))
      variants[name] = await this.urlFor(key);
    const original =
      asset.status === 'READY' ? await this.urlFor(asset.s3Key) : undefined;
    return { original, variants };
  }

  private async view(asset: MediaAsset) {
    const urls =
      asset.status === 'READY' ? await this.urlsFor(asset) : { variants: {} };
    return {
      id: asset.id,
      kind: asset.kind,
      status: asset.status,
      mime: asset.mime,
      bytes: asset.bytes,
      width: asset.width,
      height: asset.height,
      durationMs: asset.durationMs,
      attribution: asset.attribution,
      error: asset.error,
      moderation: asset.moderation,
      urls,
      createdAt: asset.createdAt,
    };
  }

  private async owned(userId: string, id: string): Promise<MediaAsset> {
    const asset = await this.prisma.mediaAsset.findUnique({ where: { id } });
    if (!asset) throw new NotFoundException(coded('MEDIA_NOT_FOUND'));
    if (asset.ownerId !== userId)
      throw new ForbiddenException(coded('NOT_MEDIA_OWNER'));
    return asset;
  }

  async get(userId: string | undefined, id: string, locale?: unknown) {
    const asset = await this.prisma.mediaAsset.findUnique({ where: { id } });
    if (!asset) throw new NotFoundException(coded('MEDIA_NOT_FOUND'));
    // A sealed picture (an occasion pack's) is its owner's alone by this route.
    if (
      (asset.status !== 'READY' || asset.isPrivate) &&
      asset.ownerId !== userId
    )
      throw new NotFoundException(coded('MEDIA_NOT_FOUND'));
    const view = await this.view(asset);
    const moderation = asset.moderation as {
      status?: string;
      reason?: string;
    } | null;
    if (moderation?.status !== 'rejected') return view;
    return {
      ...view,
      error: t(locale, 'media.rejected_by_moderation', {
        reason: moderation.reason ?? '',
      }),
    };
  }

  // ─── Profile pictures ─────────────────────────────────────────────

  /** Refuses anything but a READY image the caller uploaded. */
  async assertAvatarAsset(userId: string, id: string): Promise<void> {
    const asset = await this.owned(userId, id);
    if (asset.kind !== 'IMAGE')
      throw new BadRequestException(coded('NOT_AN_IMAGE'));
    if (asset.status !== 'READY')
      throw new BadRequestException(coded('MEDIA_NOT_READY'));
  }

  /**
   * The value stored in `User.avatarUrl`. It never expires: the route behind
   * it redirects to wherever the thumbnail lives right now, so a signed S3 URL
   * can lapse without breaking the rooms and leaderboards that copied it.
   */
  avatarUrl(id: string): string {
    return `${this.apiPublicUrl}/api/media/${id}/avatar`;
  }

  /** Where the avatar route sends the browser, or 404 for anything not shown. */
  async avatarTarget(id: string): Promise<string> {
    return this.imageTarget(id, 'thumb');
  }

  /** A quiz cover: the 800 px rendition, behind a link that never expires. */
  async coverTarget(id: string): Promise<string> {
    return this.imageTarget(id, '800');
  }

  /** The 800 px rendition behind a link that lapses, for whoever is handed it. */
  async linkFor(id: string): Promise<string | null> {
    const asset = await this.prisma.mediaAsset.findUnique({ where: { id } });
    const key = (asset?.variants as Record<string, string> | null)?.['800'];
    if (asset?.status !== 'READY' || !key || !this.storage) return null;
    return this.urlFor(key);
  }

  private async imageTarget(id: string, variant: string): Promise<string> {
    const asset = await this.prisma.mediaAsset.findUnique({ where: { id } });
    const key = (asset?.variants as Record<string, string> | null)?.[variant];
    if (
      !asset ||
      asset.kind !== 'IMAGE' ||
      asset.status !== 'READY' ||
      asset.isPrivate ||
      !key ||
      !this.storage
    )
      throw new NotFoundException(coded('MEDIA_NOT_FOUND'));
    return this.urlFor(key);
  }

  async remove(userId: string, id: string) {
    const asset = await this.owned(userId, id);
    await this.prisma.user.updateMany({
      where: { id: userId, avatarMediaId: id },
      data: { avatarMediaId: null, avatarUrl: null },
    });
    if (this.storage) {
      const keys = [
        asset.s3Key,
        ...Object.values((asset.variants ?? {}) as Record<string, string>),
      ];
      await Promise.allSettled(keys.map((key) => this.storage!.delete(key)));
    }
    await this.prisma.mediaAsset.delete({ where: { id } });
    return { removed: true };
  }

  /** Everything a client must prefetch before a quiz (or an item) starts. */
  async manifestFor(doc: QuizDocument): Promise<PreloadEntry[]> {
    const refs = doc.media ?? [];
    if (!refs.length) return [];
    const assets = await this.prisma.mediaAsset.findMany({
      where: { id: { in: refs.map((r) => r.assetId) } },
    });
    const byId = new Map(assets.map((a) => [a.id, a]));
    const out: PreloadEntry[] = [];
    for (const ref of refs) {
      const asset = byId.get(ref.assetId);
      if (!asset) {
        out.push({
          id: ref.id,
          assetId: ref.assetId,
          kind: ref.kind,
          status: 'MISSING',
          url: null,
          variants: {},
          width: null,
          height: null,
          durationMs: null,
          attribution: null,
        });
        continue;
      }
      const urls =
        asset.status === 'READY' ? await this.urlsFor(asset) : { variants: {} };
      const preferred =
        urls.variants['800'] ?? urls.variants.aac ?? urls.original ?? null;
      out.push({
        id: ref.id,
        assetId: asset.id,
        kind: ref.kind,
        status: asset.status,
        url: preferred,
        variants: urls.variants,
        width: asset.width,
        height: asset.height,
        durationMs: asset.durationMs,
        attribution: creditOf(asset.attribution),
      });
    }
    return out;
  }
}
