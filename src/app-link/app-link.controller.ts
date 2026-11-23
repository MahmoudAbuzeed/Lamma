import {
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  Query,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { coded, ReqLocale } from '../i18n';
import type { Locale } from '../i18n';
import { AppLinkService } from './app-link.service';

/** Mounted at the root of the host, outside the `/api` prefix (see `APP_LINK_ROUTES`). */
export const APP_LINK_ROUTES = [
  '.well-known/apple-app-site-association',
  '.well-known/assetlinks.json',
  'r/:code',
  'f/:code',
];

@ApiExcludeController()
@Controller()
export class AppLinkController {
  constructor(private readonly links: AppLinkService) {}

  @Get('.well-known/apple-app-site-association')
  @Header('Content-Type', 'application/json')
  @Header('Cache-Control', 'public, max-age=3600')
  apple() {
    const body = this.links.appleAssociation();
    if (!body) throw new NotFoundException(coded('NOT_FOUND'));
    return body;
  }

  @Get('.well-known/assetlinks.json')
  @Header('Cache-Control', 'public, max-age=3600')
  android() {
    const body = this.links.androidAssociation();
    if (!body) throw new NotFoundException(coded('NOT_FOUND'));
    return body;
  }

  @Get('r/:code')
  @Header('Content-Type', 'text/html; charset=utf-8')
  room(
    @Param('code') code: string,
    @Query('i') invite: string | undefined,
    @ReqLocale() locale: Locale,
  ) {
    return this.page('r', code, invite, locale);
  }

  @Get('f/:code')
  @Header('Content-Type', 'text/html; charset=utf-8')
  friend(@Param('code') code: string, @ReqLocale() locale: Locale) {
    return this.page('f', code, undefined, locale);
  }

  private page(
    kind: 'r' | 'f',
    code: string,
    invite: string | undefined,
    locale: Locale,
  ) {
    const html = this.links.landingPage(
      kind,
      code,
      typeof invite === 'string' ? invite : undefined,
      locale,
    );
    if (!html) throw new NotFoundException(coded('NOT_FOUND'));
    return html;
  }
}
