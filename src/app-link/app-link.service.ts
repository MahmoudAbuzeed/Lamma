import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { PUBLIC_STATUSES } from '../quiz/quiz.service';
import {
  DEFAULT_LOCALE,
  Locale,
  normalizeLocale,
  parseAcceptLanguage,
  t,
} from '../i18n';
import { localizeMode } from '../mode/mode-i18n';
import { paymobReturn } from '../subscription/providers/paymob-return';
import {
  badLinkPage,
  billingReturnPage,
  InvitePage,
  invitePage,
  legalPage,
  PageEnv,
  Store,
} from './app-link.pages';
import { LegalPageKind } from './app-link.legal';
import { siteAssets } from './landing/landing.assets';
import { landingPage } from './landing/landing.page';

/** The app's screen with the plans, where a buyer lands after a hosted checkout. */
const PLANS_PATH = 'plans';

/** Paths the apps claim on the link host; the share links the API hands out. */
export const APP_LINK_PATHS = ['/r/*', '/f/*', '/d/*'] as const;

export type AppLinkKind = 'r' | 'f' | 'd';

const CODE = /^[A-Za-z0-9_-]{1,64}$/;

const NAME_MAX = 60;

const clip = (s: string | null | undefined): string | undefined => {
  const v = s?.trim();
  if (!v) return undefined;
  return v.length > NAME_MAX ? `${v.slice(0, NAME_MAX - 1)}…` : v;
};

export interface RenderedPage {
  status: number;
  html: string;
}

/**
 * What the link host serves so a shared invite opens the app: the two
 * association files the operating systems fetch, and pages for a browser that
 * got the link instead of the app.
 */
@Injectable()
export class AppLinkService {
  private readonly logger = new Logger(AppLinkService.name);
  private readonly appleAppIds: string[];
  private readonly androidPackage: string;
  private readonly androidFingerprints: string[];
  private readonly scheme: string;
  private readonly paymobHmacSecret: string;
  private readonly env: PageEnv;
  private readonly site = siteAssets();

  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    const list = (key: string) =>
      (config.get<string>(key) || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    const team = config.get<string>('APPLE_TEAM_ID') || '';
    this.appleAppIds = team
      ? list('APPLE_BUNDLE_ID').map((bundle) => `${team}.${bundle}`)
      : [];
    this.androidPackage = config.get<string>('ANDROID_PACKAGE_NAME') || '';
    this.androidFingerprints = list('ANDROID_CERT_SHA256');
    this.scheme = config.get<string>('APP_LINK_SCHEME') || 'lamma';
    this.paymobHmacSecret = config.get<string>('PAYMOB_HMAC_SECRET') || '';
    const appStoreUrl = config.get<string>('APP_STORE_URL') || '';
    const playStoreUrl = config.get<string>('PLAY_STORE_URL') || '';
    const stores: Store[] = [];
    if (appStoreUrl)
      stores.push({
        href: appStoreUrl,
        kind: /^https:\/\/testflight\.apple\.com\//i.test(appStoreUrl)
          ? 'testflight'
          : 'app_store',
      });
    if (playStoreUrl) stores.push({ href: playStoreUrl, kind: 'play' });
    const linkBase = (config.get<string>('APP_LINK_BASE') || '').replace(
      /\/+$/,
      '',
    );
    this.env = {
      stores,
      appStoreId: /^https:\/\/(?:apps|itunes)\.apple\.com\/.*\/id(\d+)/i.exec(
        appStoreUrl,
      )?.[1],
      linkBase: linkBase || undefined,
    };
  }

  /** `apple-app-site-association`, or null until the team and bundle ids are set. */
  appleAssociation(): object | null {
    if (!this.appleAppIds.length) return null;
    return {
      applinks: {
        details: [
          {
            appIDs: this.appleAppIds,
            components: APP_LINK_PATHS.map((path) => ({ '/': path })),
          },
        ],
      },
    };
  }

  /**
   * `assetlinks.json`: the package with its signing fingerprints, or an empty
   * statement list (valid, and claims nothing) until both are set.
   */
  androidAssociation(): object[] {
    if (!this.androidPackage || !this.androidFingerprints.length) return [];
    return [
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: this.androidPackage,
          sha256_cert_fingerprints: this.androidFingerprints,
        },
      },
    ];
  }

  /**
   * The page's language: an Arabic or English choice in Accept-Language, any
   * other language reads English, and no header at all (a link preview
   * crawler) falls back to the room's own language.
   */
  pageLocale(acceptLanguage: string | string[] | undefined, fallback?: string) {
    const header = Array.isArray(acceptLanguage)
      ? acceptLanguage.join(',')
      : acceptLanguage;
    if (!header?.trim()) return normalizeLocale(fallback) ?? DEFAULT_LOCALE;
    return parseAcceptLanguage(header) ?? 'en';
  }

  /** The host's root, Lamma's landing page: a `?lang=` choice wins over the browser's languages. */
  homePage(lang: unknown, acceptLanguage?: string | string[]): string {
    return landingPage(
      normalizeLocale(lang) ?? this.pageLocale(acceptLanguage),
      this.env,
      this.site,
    );
  }

  /** `/privacy`, `/terms` or `/support`: a `?lang=` choice wins over the browser's languages. */
  legalPage(
    kind: LegalPageKind,
    lang: unknown,
    acceptLanguage?: string | string[],
  ): string {
    return legalPage(
      normalizeLocale(lang) ?? this.pageLocale(acceptLanguage),
      this.env,
      kind,
    );
  }

  /**
   * `/billing/return`, where a hosted checkout sends the buyer when it ends:
   * the outcome when the provider signed it, and the button back to the plans.
   */
  billingReturnPage(
    query: Record<string, unknown>,
    acceptLanguage?: string | string[],
  ): string {
    return billingReturnPage(
      this.pageLocale(acceptLanguage),
      this.env,
      paymobReturn(query, this.paymobHmacSecret),
      `${this.scheme}://${PLANS_PATH}`,
    );
  }

  /**
   * `lamma://…` as Chrome on Android opens it best: an intent naming the
   * package, so a phone without the app lands on its store page (or the
   * Play link, when set) instead of nothing. Undefined until the package is set.
   */
  androidIntent(appUrl: string): string | undefined {
    if (!this.androidPackage) return undefined;
    const rest = appUrl.slice(`${this.scheme}://`.length);
    const play = this.env.stores.find((s) => s.kind === 'play')?.href;
    const fallback = play
      ? `S.browser_fallback_url=${encodeURIComponent(play)};`
      : '';
    return `intent://${rest}#Intent;scheme=${this.scheme};package=${this.androidPackage};${fallback}end`;
  }

  /** The page behind `/r/<code>?i=<invite>`, `/f/<code>` or `/d/<code>`. */
  async invitePage(
    kind: AppLinkKind,
    code: string,
    invite: unknown,
    acceptLanguage?: string | string[],
  ): Promise<RenderedPage> {
    if (!CODE.test(code))
      return {
        status: 404,
        html: badLinkPage(this.pageLocale(acceptLanguage), this.env),
      };
    const inviteCode =
      kind === 'r' && typeof invite === 'string' && CODE.test(invite)
        ? invite
        : undefined;
    const query = inviteCode ? `?i=${inviteCode}` : '';
    const path = `/${kind}/${code}${query}`;
    const appUrl = `${this.scheme}://${kind}${path.slice(2)}`;
    const androidUrl = this.androidIntent(appUrl);
    let page: InvitePage;
    let lang: string | undefined;
    try {
      if (kind === 'r') {
        const found = await this.room(code, inviteCode);
        lang = found?.lang;
        page = found
          ? {
              kind,
              state: 'open',
              code: code.toUpperCase(),
              appUrl,
              androidUrl,
              path,
              ...found.view,
            }
          : { kind, state: 'ended', path };
      } else if (kind === 'd') {
        const dare = await this.dare(code, this.pageLocale(acceptLanguage));
        page = dare
          ? { kind, state: 'open', appUrl, androidUrl, path, dare }
          : { kind, state: 'ended', path };
      } else {
        const found = await this.friend(code);
        page = found
          ? {
              kind,
              state: 'open',
              appUrl,
              androidUrl,
              path,
              inviter: found.inviter,
            }
          : { kind, state: 'ended', path };
      }
    } catch (err) {
      // The page still opens the app when the lookup fails.
      this.logger.warn(`invite page lookup failed: ${(err as Error).message}`);
      page =
        kind === 'r'
          ? {
              kind,
              state: 'open',
              code: code.toUpperCase(),
              appUrl,
              androidUrl,
              path,
            }
          : { kind, state: 'open', appUrl, androidUrl, path };
    }
    const locale: Locale = this.pageLocale(acceptLanguage, lang);
    return {
      status: page.state === 'ended' ? 404 : 200,
      html: invitePage(locale, this.env, page),
    };
  }

  /** An open room and what the page can say about it, or null when it is gone or the invite cannot let anyone in. */
  private async room(code: string, inviteCode?: string) {
    const room = await this.prisma.room.findUnique({
      where: { code: code.toUpperCase() },
      select: {
        id: true,
        code: true,
        title: true,
        lang: true,
        status: true,
        visibility: true,
        settings: true,
        host: { select: { name: true } },
      },
    });
    if (!room || room.status === 'CLOSED') return null;
    let inviter: string | undefined;
    if (inviteCode && inviteCode.toUpperCase() !== room.code) {
      const invite = await this.prisma.invite.findUnique({
        where: { code: inviteCode.toUpperCase() },
        select: {
          roomId: true,
          expiresAt: true,
          uses: true,
          maxUses: true,
          fromUser: { select: { name: true } },
        },
      });
      const usable =
        !!invite &&
        invite.roomId === room.id &&
        invite.expiresAt > new Date() &&
        invite.uses < invite.maxUses;
      // A private room lets in only a live invite (or its own code).
      if (!usable && room.visibility === 'PRIVATE') return null;
      if (usable) inviter = clip(invite.fromUser.name);
    }
    const nextQuizId = (room.settings as { nextQuizId?: unknown } | null)
      ?.nextQuizId;
    const quiz =
      typeof nextQuizId === 'string'
        ? await this.prisma.quiz.findUnique({
            where: { id: nextQuizId },
            select: { title: true, status: true },
          })
        : null;
    return {
      lang: room.lang,
      view: {
        inviter,
        host: clip(room.host.name),
        title: clip(room.title),
        // A private pack's title stays private.
        quiz:
          quiz && PUBLIC_STATUSES.includes(quiz.status)
            ? clip(quiz.title)
            : undefined,
      },
    };
  }

  /** Whose score a live dare holds, and on what; null when its day is over. */
  private async dare(code: string, locale: Locale) {
    const dare = await this.prisma.scoreDare.findUnique({
      where: { code: code.toUpperCase() },
      select: {
        score: true,
        game: true,
        expiresAt: true,
        user: { select: { name: true } },
        quiz: { select: { title: true, status: true } },
      },
    });
    if (!dare || dare.expiresAt <= new Date()) return null;
    if (dare.quiz?.status === 'REMOVED') return null;
    // A game with no quiz goes by the name of its mode.
    const mode = dare.game
      ? await this.prisma.mode.findUnique({ where: { slug: dare.game } })
      : null;
    return {
      name: clip(dare.user.name) ?? t(locale, 'link.brand'),
      game:
        clip(dare.quiz?.title) ??
        (mode ? localizeMode(mode, locale).name : t(locale, 'link.brand')),
      score: dare.score,
    };
  }

  /** The inviter of a live friend link, or null when it has ended. */
  private async friend(code: string) {
    const invite = await this.prisma.invite.findUnique({
      where: { code: code.toUpperCase() },
      select: {
        kind: true,
        expiresAt: true,
        uses: true,
        maxUses: true,
        fromUser: { select: { name: true } },
      },
    });
    if (
      !invite ||
      invite.kind !== 'FRIEND' ||
      invite.expiresAt <= new Date() ||
      invite.uses >= invite.maxUses
    )
      return null;
    return { inviter: clip(invite.fromUser.name) };
  }
}
