import {
  BadRequestException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Put,
  Req,
  Res,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { SKIP_ALL_THROTTLERS } from '../common/throttlers';
import type { Request, Response } from 'express';
import { MediaService } from './media.service';
import { LocalDriver } from './storage';
import { coded } from '../i18n';

const MIME_BY_EXT: Record<string, string> = {
  webp: 'image/webp',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  mp4: 'video/mp4',
  svg: 'image/svg+xml',
};

/** Only active with the local-disk media driver (development and CI). */
@ApiExcludeController()
@SkipThrottle(SKIP_ALL_THROTTLERS)
@Controller('files')
export class FilesController {
  constructor(private readonly media: MediaService) {}

  private local(): LocalDriver {
    const s = this.media.storage;
    if (!s || s.kind !== 'local')
      throw new NotFoundException(coded('NOT_FOUND'));
    return s as LocalDriver;
  }

  @Put('upload/:token')
  async upload(@Param('token') token: string, @Req() req: Request) {
    const local = this.local();
    const grant = local.verifyUploadToken(token);
    if (!grant) throw new BadRequestException(coded('UPLOAD_TOKEN_INVALID'));
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || body.length === 0)
      throw new BadRequestException(coded('UPLOAD_BODY_EMPTY'));
    if (body.length > grant.bytes * 1.05 + 1024)
      throw new BadRequestException(coded('UPLOAD_BODY_TOO_LARGE'));
    await local.put(grant.key, body, grant.contentType);
    return { ok: true };
  }

  @Get('*path')
  async file(@Param('path') path: string | string[], @Res() res: Response) {
    const local = this.local();
    const key = Array.isArray(path) ? path.join('/') : path;
    if (key.includes('..')) throw new NotFoundException(coded('NOT_FOUND'));
    const head = await local.head(key);
    if (!head) throw new NotFoundException(coded('NOT_FOUND'));
    const ext = key.split('.').pop() ?? '';
    const body = await local.get(key);
    res.setHeader(
      'content-type',
      MIME_BY_EXT[ext] ?? 'application/octet-stream',
    );
    res.setHeader('cache-control', 'public, max-age=3600');
    res.send(body);
  }
}
