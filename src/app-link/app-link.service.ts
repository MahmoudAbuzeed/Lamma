import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Locale } from '../i18n';

/** Paths the apps claim on the link host; the share links the API hands out. */
export const APP_LINK_PATHS = ['/r/*', '/f/*'] as const;

export type AppLinkKind = 'r' | 'f';

const CODE = /^[A-Za-z0-9_-]{1,64}$/;

const COPY = {
  ar: {
    r: 'اتعزمت على لمّة',
    f: 'صاحبك عايز يضيفك على لمّة',
    open: 'افتح في لمّة',
    get: 'لسه ما نزّلتش لمّة؟',
    ios: 'App Store',
    android: 'Google Play',
  },
  en: {
    r: 'You are invited to a Lamma room',
    f: 'A friend wants to add you on Lamma',
    open: 'Open in Lamma',
    get: 'No Lamma yet?',
    ios: 'App Store',
    android: 'Google Play',
  },
};

const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ]!,
  );

/**
 * What the link host serves so a shared invite opens the app: the two
 * association files the operating systems fetch, and a page for a browser
 * that got the link instead of the app.
 */
@Injectable()
export class AppLinkService {
  private readonly appleAppIds: string[];
  private readonly androidPackage: string;
  private readonly androidFingerprints: string[];
  private readonly scheme: string;
  private readonly appStoreUrl: string;
  private readonly playStoreUrl: string;

  constructor(config: ConfigService) {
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
    this.appStoreUrl = config.get<string>('APP_STORE_URL') || '';
    this.playStoreUrl = config.get<string>('PLAY_STORE_URL') || '';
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

  /** `assetlinks.json`, or null until the package and its signing fingerprints are set. */
  androidAssociation(): object[] | null {
    if (!this.androidPackage || !this.androidFingerprints.length) return null;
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

  /** The page behind a share link, or null for a code that cannot be one of ours. */
  landingPage(
    kind: AppLinkKind,
    code: string,
    invite: string | undefined,
    locale: Locale,
  ): string | null {
    if (!CODE.test(code)) return null;
    const query = invite && CODE.test(invite) ? `?i=${invite}` : '';
    const appUrl = `${this.scheme}://${kind}/${code}${query}`;
    const arabic = locale !== 'en';
    const copy = arabic ? COPY.ar : COPY.en;
    const stores = [
      this.appStoreUrl && { href: this.appStoreUrl, label: copy.ios },
      this.playStoreUrl && { href: this.playStoreUrl, label: copy.android },
    ].filter((s): s is { href: string; label: string } => !!s);
    const storeLinks = stores.length
      ? `<p class="get">${copy.get}</p><p class="stores">${stores
          .map((s) => `<a href="${escapeHtml(s.href)}">${s.label}</a>`)
          .join('')}</p>`
      : '';
    return `<!doctype html>
<html lang="${arabic ? 'ar' : 'en'}" dir="${arabic ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${arabic ? 'لمّة' : 'Lamma'}</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f6f4ee; color: #12302c; font: 17px/1.6 -apple-system, "Segoe UI", Roboto, "Noto Sans Arabic", sans-serif; }
  main { width: min(22rem, calc(100vw - 3rem)); text-align: center; }
  h1 { margin: 0 0 .25rem; font-size: 2.25rem; color: #16756b; }
  p { margin: 0 0 1.5rem; }
  .open { display: block; padding: .9rem 1rem; border-radius: 999px; background: #16756b; color: #fff; font-weight: 700; text-decoration: none; }
  .get { margin: 2rem 0 .5rem; font-size: .9rem; opacity: .7; }
  .stores { display: flex; gap: .75rem; justify-content: center; margin: 0; }
  .stores a { color: #16756b; font-weight: 600; }
</style>
</head>
<body>
<main>
<h1>${arabic ? 'لمّة' : 'Lamma'}</h1>
<p>${copy[kind]}</p>
<a class="open" href="${escapeHtml(appUrl)}">${copy.open}</a>
${storeLinks}
</main>
</body>
</html>
`;
  }
}
