import {
  Controller,
  Get,
  Header,
  Headers,
  NotFoundException,
  Param,
  Query,
  Res,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Response } from 'express';
import { coded } from '../i18n';
import { AppLinkService, type AppLinkKind } from './app-link.service';

/** Mounted at the root of the host, outside the `/api` prefix; `main.ts` serves `/`. */
export const APP_LINK_ROUTES = [
  '.well-known/apple-app-site-association',
  '.well-known/assetlinks.json',
  'r/:code',
  'f/:code',
  'd/:code',
  'privacy',
  'terms',
  'support',
  'billing/return',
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
  @Header('Content-Type', 'application/json')
  @Header('Cache-Control', 'public, max-age=3600')
  android() {
    return this.links.androidAssociation();
  }

  @Get('r/:code')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  room(
    @Param('code') code: string,
    @Query('i') invite: unknown,
    @Headers('accept-language') acceptLanguage: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.page(res, 'r', code, invite, acceptLanguage);
  }

  @Get('f/:code')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  friend(
    @Param('code') code: string,
    @Headers('accept-language') acceptLanguage: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.page(res, 'f', code, undefined, acceptLanguage);
  }

  @Get('d/:code')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  dare(
    @Param('code') code: string,
    @Headers('accept-language') acceptLanguage: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.page(res, 'd', code, undefined, acceptLanguage);
  }

  /** The store listings link these three; the language follows `?lang=` or the browser. */
  @Get('privacy')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'public, max-age=300')
  @Header('Vary', 'Accept-Language')
  privacy(
    @Query('lang') lang: unknown,
    @Headers('accept-language') acceptLanguage: string | undefined,
  ) {
    return this.links.legalPage('privacy', lang, acceptLanguage);
  }

  @Get('terms')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'public, max-age=300')
  @Header('Vary', 'Accept-Language')
  terms(
    @Query('lang') lang: unknown,
    @Headers('accept-language') acceptLanguage: string | undefined,
  ) {
    return this.links.legalPage('terms', lang, acceptLanguage);
  }

  @Get('support')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'public, max-age=300')
  @Header('Vary', 'Accept-Language')
  support(
    @Query('lang') lang: unknown,
    @Headers('accept-language') acceptLanguage: string | undefined,
  ) {
    return this.links.legalPage('support', lang, acceptLanguage);
  }

  @Get('billing/return')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  billingReturn(
    @Query() query: Record<string, unknown>,
    @Headers('accept-language') acceptLanguage: string | undefined,
  ) {
    return this.links.billingReturnPage(query, acceptLanguage);
  }

  private async page(
    res: Response,
    kind: AppLinkKind,
    code: string,
    invite: unknown,
    acceptLanguage: string | undefined,
  ) {
    const page = await this.links.invitePage(
      kind,
      code,
      invite,
      acceptLanguage,
    );
    res.status(page.status);
    return page.html;
  }
}
