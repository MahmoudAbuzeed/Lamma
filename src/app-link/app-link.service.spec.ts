import * as crypto from 'crypto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { makePrisma } from '../../test/kit/mocks';
import { DeleteAccountDto } from '../auth/dto/delete-account.dto';
import { checkContent } from '../content-policy/content-policy';
import { QURAN_TEXT_CREDIT, quranIndex } from '../content-policy/quran-corpus';
import {
  DELETE_ACCOUNT_PHRASE,
  LAMMA_SUPPORT_EMAIL,
  LEGAL,
  LEGAL_PAGES,
} from './app-link.legal';
import { AppLinkService } from './app-link.service';

const HOUR = 3600 * 1000;

const ROOM = {
  id: 'room-1',
  code: 'ABC123',
  title: null as string | null,
  lang: 'ar-EG',
  status: 'OPEN',
  visibility: 'PRIVATE',
  settings: {} as Record<string, unknown>,
  host: { name: 'Host' },
};

const INVITE = {
  roomId: 'room-1',
  expiresAt: new Date(Date.now() + HOUR),
  uses: 0,
  maxUses: 50,
  fromUser: { name: 'سارة' },
};

function make(
  env: Record<string, string> = {},
  db: {
    room?: unknown;
    invite?: unknown;
    quiz?: unknown;
    dare?: unknown;
    mode?: unknown;
    fail?: boolean;
  } = {},
) {
  const lookup = (v: unknown) =>
    db.fail
      ? jest.fn().mockRejectedValue(new Error('db down'))
      : jest.fn().mockResolvedValue(v ?? null);
  const prisma = makePrisma({
    room: { findUnique: lookup(db.room) },
    invite: { findUnique: lookup(db.invite) },
    quiz: { findUnique: lookup(db.quiz) },
    scoreDare: { findUnique: lookup(db.dare) },
    mode: { findUnique: lookup(db.mode) },
  });
  return new AppLinkService(
    { get: (key: string) => env[key] } as never,
    prisma as never,
  );
}

describe('AppLinkService', () => {
  describe('apple-app-site-association', () => {
    it('is absent until the team and bundle ids are set', () => {
      expect(make().appleAssociation()).toBeNull();
      expect(
        make({ APPLE_BUNDLE_ID: 'app.lamma.lamma' }).appleAssociation(),
      ).toBeNull();
      expect(make({ APPLE_TEAM_ID: 'TEAM' }).appleAssociation()).toBeNull();
    });

    it('claims the room and friend links for every bundle id', () => {
      const body = make({
        APPLE_TEAM_ID: 'TEAM',
        APPLE_BUNDLE_ID: 'app.lamma.lamma, app.lamma.partner',
      }).appleAssociation();
      expect(body).toEqual({
        applinks: {
          details: [
            {
              appIDs: ['TEAM.app.lamma.lamma', 'TEAM.app.lamma.partner'],
              components: [{ '/': '/r/*' }, { '/': '/f/*' }, { '/': '/d/*' }],
            },
          ],
        },
      });
    });
  });

  describe('assetlinks.json', () => {
    it('is an empty statement list until the package and a fingerprint are set', () => {
      expect(make().androidAssociation()).toEqual([]);
      expect(
        make({ ANDROID_PACKAGE_NAME: 'app.lamma.lammah' }).androidAssociation(),
      ).toEqual([]);
    });

    it('lists the package with its signing fingerprints', () => {
      expect(
        make({
          ANDROID_PACKAGE_NAME: 'app.lamma.lammah',
          ANDROID_CERT_SHA256: 'AA:BB, CC:DD',
        }).androidAssociation(),
      ).toEqual([
        {
          relation: ['delegate_permission/common.handle_all_urls'],
          target: {
            namespace: 'android_app',
            package_name: 'app.lamma.lammah',
            sha256_cert_fingerprints: ['AA:BB', 'CC:DD'],
          },
        },
      ]);
    });
  });

  describe('page language', () => {
    const links = make();
    it.each([
      ['ar-EG,ar;q=0.9', undefined, 'ar-EG'],
      ['ar-SA', undefined, 'ar'],
      ['ar-AE,en;q=0.5', undefined, 'ar'],
      ['en-GB', undefined, 'en'],
      ['fr-FR,fr;q=0.9', undefined, 'en'],
      ['de, ar-EG;q=0.2', undefined, 'ar-EG'],
      [undefined, 'ar', 'ar'],
      ['', 'en', 'en'],
      [undefined, undefined, 'ar-EG'],
    ])('%p with room language %p reads %p', (header, fallback, locale) => {
      expect(links.pageLocale(header, fallback)).toBe(locale);
    });
  });

  describe('room page', () => {
    it('names the inviter, the room and the quiz, and keeps the code visible', async () => {
      const page = await make(
        { APP_STORE_URL: 'https://apps.apple.com/eg/app/lamma/id6700000001' },
        {
          room: {
            ...ROOM,
            title: 'سهرة الخميس',
            settings: { nextQuizId: 'q1' },
          },
          invite: INVITE,
          quiz: { title: 'عواصم العالم', status: 'LAB' },
        },
      ).invitePage('r', 'abc123', 'inv_9', 'ar-EG');
      expect(page.status).toBe(200);
      expect(page.html).toContain('dir="rtl"');
      expect(page.html).toContain('سارة عزمك على لمّة');
      expect(page.html).toContain('الروم: سهرة الخميس');
      expect(page.html).toContain('الكويز: عواصم العالم');
      expect(page.html).toContain('<output>ABC123</output>');
      expect(page.html).toContain('href="lamma://r/abc123?i=inv_9"');
      expect(page.html).toContain('نزّلها من App Store');
      expect(page.html).toContain(
        '<meta name="apple-itunes-app" content="app-id=6700000001">',
      );
    });

    it('gives Android an intent link to the package, with the Play link to fall back on', async () => {
      const db = { room: ROOM, invite: INVITE };
      const page = await make(
        {
          ANDROID_PACKAGE_NAME: 'app.lamma.lammah',
          PLAY_STORE_URL:
            'https://play.google.com/store/apps/details?id=app.lamma.lammah',
        },
        db,
      ).invitePage('r', 'ABC123', 'inv_9', 'en');
      expect(page.html).toContain('href="lamma://r/ABC123?i=inv_9"');
      expect(page.html).toContain(
        'data-android="intent://r/ABC123?i=inv_9#Intent;scheme=lamma;package=app.lamma.lammah;S.browser_fallback_url=https%3A%2F%2Fplay.google.com%2Fstore%2Fapps%2Fdetails%3Fid%3Dapp.lamma.lammah;end"',
      );
      expect(page.html).toContain('/Android/i.test(navigator.userAgent)');
      const bare = await make({}, db).invitePage('r', 'ABC123', 'inv_9', 'en');
      expect(bare.html).not.toContain('data-android="');
      const friend = await make(
        { ANDROID_PACKAGE_NAME: 'app.lamma.lammah' },
        { invite: { ...INVITE, kind: 'FRIEND' } },
      ).invitePage('f', 'FRIEND1', undefined, 'en');
      expect(friend.html).toContain(
        'data-android="intent://f/FRIEND1#Intent;scheme=lamma;package=app.lamma.lammah;end"',
      );
    });

    describe('a dare', () => {
      const DARE = {
        score: 940,
        game: null as string | null,
        expiresAt: new Date(Date.now() + HOUR),
        user: { name: '<b>نور</b>' },
        quiz: { title: 'عواصم', status: 'PUBLISHED' } as object | null,
      };

      it('names who dares, on what and the score to beat', async () => {
        const res = await make({}, { dare: DARE }).invitePage(
          'd',
          'ABCD2345',
          undefined,
          'en',
        );
        expect(res.status).toBe(200);
        expect(res.html).toContain('dares you at “عواصم”');
        expect(res.html).toContain('The score to beat is 940');
        expect(res.html).toContain('lamma://d/ABCD2345');
        expect(res.html).not.toContain('<b>نور');
      });

      it('calls a game with no quiz by the name of its mode', async () => {
        const res = await make(
          {},
          {
            dare: { ...DARE, quiz: null, game: 'quick-eye' },
            mode: {
              slug: 'quick-eye',
              isOfficial: true,
              name: 'العين السريعة',
              description: '',
            },
          },
        ).invitePage('d', 'ABCD2345', undefined, 'ar-EG');
        expect(res.html).toContain('في «العين السريعة»');
      });

      it('ends with its day, and with its quiz', async () => {
        for (const dare of [
          null,
          { ...DARE, expiresAt: new Date(Date.now() - 1) },
          { ...DARE, quiz: { title: 'عواصم', status: 'REMOVED' } },
        ]) {
          const res = await make({}, { dare }).invitePage(
            'd',
            'ABCD2345',
            undefined,
            'en',
          );
          expect(res.status).toBe(404);
          expect(res.html).toContain('This dare has run out');
          expect(res.html).not.toContain('عواصم');
        }
      });

      it('still opens the app when the lookup fails', async () => {
        const res = await make({}, { fail: true }).invitePage(
          'd',
          'ABCD2345',
          undefined,
          'en',
        );
        expect(res.status).toBe(200);
        expect(res.html).toContain('A friend dares you on Lamma');
        expect(res.html).toContain('lamma://d/ABCD2345');
      });
    });

    it('reads fusha for a Gulf browser and English for any other language', async () => {
      const db = { room: ROOM, invite: INVITE };
      const msa = await make({}, db).invitePage('r', 'ABC123', 'inv', 'ar-SA');
      expect(msa.html).toContain('سارة يدعوك إلى لمّة');
      expect(msa.html).toContain('رمز الغرفة');
      const en = await make({}, db).invitePage('r', 'ABC123', 'inv', 'fr');
      expect(en.html).toContain('dir="ltr"');
      expect(en.html).toContain('سارة invited you to a Lamma room');
      expect(en.html).toContain('Room code');
    });

    it('shares a preview: title, description, url and the banner argument', async () => {
      const page = await make(
        {
          APP_LINK_BASE: 'https://lamma.example/',
          APP_STORE_URL: 'https://apps.apple.com/app/id42',
        },
        { room: { ...ROOM, title: 'Friday' }, invite: INVITE },
      ).invitePage('r', 'ABC123', 'inv', 'en');
      expect(page.html).toContain(
        '<meta property="og:title" content="سارة invited you to a Lamma room">',
      );
      expect(page.html).toContain(
        '<meta property="og:description" content="Room: Friday · Trivia and challenges to play with friends, ad-free.">',
      );
      expect(page.html).toContain('<meta name="description" content="Room:');
      expect(page.html).toContain(
        '<meta property="og:url" content="https://lamma.example/r/ABC123?i=inv">',
      );
      expect(page.html).toContain(
        '<meta name="twitter:card" content="summary">',
      );
      expect(page.html).toContain(
        'content="app-id=42, app-argument=https://lamma.example/r/ABC123?i=inv"',
      );
      expect(page.html).not.toContain('og:image');
    });

    it('falls back to the host when the room has no title, and to the room language without a header', async () => {
      const page = await make({}, { room: { ...ROOM, lang: 'ar' } }).invitePage(
        'r',
        'ABC123',
        undefined,
        undefined,
      );
      expect(page.html).toContain('أنت مدعوّ إلى لمّة');
      expect(page.html).toContain('غرفة Host');
    });

    it('keeps a private pack’s title off the page', async () => {
      const page = await make(
        {},
        {
          room: { ...ROOM, settings: { nextQuizId: 'q1' } },
          quiz: { title: 'My secret pack', status: 'PRIVATE' },
        },
      ).invitePage('r', 'ABC123', undefined, 'en');
      expect(page.html).not.toContain('My secret pack');
    });

    it('escapes every name it shows', async () => {
      const page = await make(
        {},
        {
          room: { ...ROOM, title: '"><script>alert(1)</script>' },
          invite: {
            ...INVITE,
            fromUser: { name: '<img src=x onerror=alert(1)>' },
          },
        },
      ).invitePage('r', 'ABC123', 'inv', 'en');
      expect(page.html).not.toContain('<script>alert');
      expect(page.html).not.toContain('<img');
      expect(page.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    });

    it.each([
      ['an unknown room', { room: null }],
      ['a closed room', { room: { ...ROOM, status: 'CLOSED' } }],
      [
        'an expired invite to a private room',
        {
          room: ROOM,
          invite: { ...INVITE, expiresAt: new Date(Date.now() - HOUR) },
        },
      ],
      [
        'a used-up invite to a private room',
        { room: ROOM, invite: { ...INVITE, uses: 50 } },
      ],
      [
        'an invite to another private room',
        { room: ROOM, invite: { ...INVITE, roomId: 'room-2' } },
      ],
    ])(
      'says the invite has ended for %s, and still offers the store',
      async (_, db) => {
        const page = await make(
          { APP_STORE_URL: 'https://testflight.apple.com/join/AbCdEf' },
          db,
        ).invitePage('r', 'ABC123', 'inv', 'en');
        expect(page.status).toBe(404);
        expect(page.html).toContain('This invite has ended');
        expect(page.html).toContain(
          'href="https://testflight.apple.com/join/AbCdEf"',
        );
        expect(page.html).toContain('Try it on TestFlight');
        expect(page.html).not.toContain('apple-itunes-app');
        expect(page.html).not.toContain('lamma://');
      },
    );

    it('a public room still opens with an expired invite, without naming anyone', async () => {
      const page = await make(
        {},
        {
          room: { ...ROOM, visibility: 'PUBLIC' },
          invite: { ...INVITE, expiresAt: new Date(Date.now() - HOUR) },
        },
      ).invitePage('r', 'ABC123', 'inv', 'en');
      expect(page.status).toBe(200);
      expect(page.html).toContain('You are invited to a Lamma room');
    });

    it('the room code itself counts as an invite to its private room', async () => {
      const page = await make({}, { room: ROOM }).invitePage(
        'r',
        'ABC123',
        'abc123',
        'en',
      );
      expect(page.status).toBe(200);
    });

    it('still opens the app when the lookup fails', async () => {
      const page = await make({}, { fail: true }).invitePage(
        'r',
        'ABC123',
        'inv',
        'en',
      );
      expect(page.status).toBe(200);
      expect(page.html).toContain('href="lamma://r/ABC123?i=inv"');
    });

    it('uses the configured scheme and shows no store section without stores', async () => {
      const page = await make(
        { APP_LINK_SCHEME: 'lammadev' },
        { room: ROOM },
      ).invitePage('r', 'ROOM', undefined, 'en');
      expect(page.html).toContain('href="lammadev://r/ROOM"');
      expect(page.html).not.toContain('class="get"');
    });
  });

  describe('friend page', () => {
    it('names the friend while the link is live', async () => {
      const page = await make(
        {
          PLAY_STORE_URL: 'https://play.google.com/store/apps/details?id=a&b=c',
        },
        { invite: { ...INVITE, kind: 'FRIEND', roomId: null } },
      ).invitePage('f', 'XYZ', undefined, 'ar-EG');
      expect(page.status).toBe(200);
      expect(page.html).toContain('سارة عايز يضيفك على لمّة');
      expect(page.html).toContain('href="lamma://f/XYZ"');
      expect(page.html).toContain(
        'href="https://play.google.com/store/apps/details?id=a&amp;b=c"',
      );
      expect(page.html).not.toContain('<output>');
    });

    it.each([
      ['unknown', null],
      ['a room invite', { ...INVITE, kind: 'ROOM' }],
      ['expired', { ...INVITE, kind: 'FRIEND', expiresAt: new Date(0) }],
      ['used up', { ...INVITE, kind: 'FRIEND', uses: 50 }],
    ])('has ended when %s', async (_, invite) => {
      const page = await make({}, { invite }).invitePage(
        'f',
        'XYZ',
        undefined,
        'en',
      );
      expect(page.status).toBe(404);
      expect(page.html).toContain('This link has expired');
    });
  });

  describe('a link that cannot be ours', () => {
    it.each([
      '<script>',
      'a b',
      'a/b',
      'ab.cd',
      '',
      'x'.repeat(65),
      '"onload="',
    ])('answers a bad-link page for %p without echoing it', async (code) => {
      const page = await make().invitePage('r', code, undefined, 'en');
      expect(page.status).toBe(404);
      expect(page.html).toContain('This link is not valid');
      if (code) expect(page.html).not.toContain(code);
    });

    it('drops an invite that is not a code', async () => {
      const page = await make(
        {},
        { room: { ...ROOM, visibility: 'PUBLIC' } },
      ).invitePage('r', 'ROOM', '"><script>', 'en');
      expect(page.html).toContain('href="lamma://r/ROOM"');
      expect(page.html).not.toContain('"><script>');
    });
  });

  describe('the page a hosted checkout returns to', () => {
    const SECRET = 'hmac-secret';
    /** A redirect Paymob signed: only `success` and `pending` carry a value. */
    const signed = (fields: { success: string; pending: string }) => ({
      ...fields,
      hmac: crypto
        .createHmac('sha512', SECRET)
        .update(`${fields.pending}${fields.success}`)
        .digest('hex'),
    });

    it('says what the provider signed, and leads back to the plans', () => {
      const svc = make({ PAYMOB_HMAC_SECRET: SECRET });
      const paid = svc.billingReturnPage(
        signed({ success: 'true', pending: 'false' }),
        'en',
      );
      expect(paid).toContain('<h1>Payment received</h1>');
      expect(paid).toContain('<a class="btn open" href="lamma://plans">');
      expect(paid).toContain('noindex');
      expect(
        svc.billingReturnPage(
          signed({ success: 'false', pending: 'true' }),
          'en',
        ),
      ).toContain('<h1>Your payment is being confirmed</h1>');
      expect(
        svc.billingReturnPage(
          signed({ success: 'false', pending: 'false' }),
          'ar-EG',
        ),
      ).toContain('<h1>الدفع ما تمّش</h1>');
    });

    it('promises nothing for an address anybody could have typed', () => {
      const typed = { success: 'true', pending: 'false', hmac: 'abc' };
      for (const svc of [make({ PAYMOB_HMAC_SECRET: SECRET }), make()]) {
        const html = svc.billingReturnPage(typed, 'en');
        expect(html).toContain('<h1>Back to Lamma</h1>');
        expect(html).not.toContain('Payment received');
        expect(html).toContain('href="lamma://plans"');
      }
      expect(make().billingReturnPage({}, 'ar')).toContain(
        '<h1>عد إلى لمّة</h1>',
      );
    });

    it('shows nothing of the address, follows the scheme, and has no app banner', () => {
      const html = make({
        APP_LINK_SCHEME: 'lammadev',
        APP_STORE_URL: 'https://apps.apple.com/app/id42',
        APP_LINK_BASE: 'https://link.test',
      }).billingReturnPage(
        { id: '<script>x</script>', order: '991', 'source_data.pan': '2346' },
        'en',
      );
      expect(html).toContain('href="lammadev://plans"');
      expect(html).not.toContain('script>x');
      expect(html).not.toContain('2346');
      expect(html).not.toContain('991');
      expect(html).not.toContain('apple-itunes-app');
    });
  });

  describe('home page', () => {
    it('is the landing page, with the stores that are set', () => {
      const html = make({
        APP_STORE_URL: 'https://apps.apple.com/app/id42',
      }).homePage(undefined, 'en');
      expect(html).toContain('<title>Lamma: Trivia with Friends</title>');
      expect(html).toContain('href="https://apps.apple.com/app/id42"');
      expect(html).toContain('content="app-id=42"');
      expect(html).toContain('data-soon="Google Play"');
      expect(html).not.toContain('noindex');
      expect(html).toContain('rel="icon"');
    });

    it('follows `?lang=` before the browser', () => {
      const svc = make();
      expect(svc.homePage('ar', 'en')).toContain('dir="rtl"');
      expect(svc.homePage('en', 'ar-EG')).toContain('dir="ltr"');
      expect(svc.homePage('xx', 'en')).toContain('dir="ltr"');
      expect(svc.homePage(undefined, undefined)).toContain('dir="rtl"');
    });
  });

  describe('privacy, terms and support pages', () => {
    const PAGES = [
      ['privacy', 'سياسة الخصوصية', 'Privacy policy'],
      ['terms', 'شروط الاستخدام', 'Terms of use'],
      ['support', 'المساعدة والدعم', 'Help and support'],
    ] as const;

    it.each(PAGES)(
      '%s reads Egyptian Arabic when no language is given, with the support email',
      (kind, ar) => {
        const html = make().legalPage(kind, undefined, undefined);
        expect(html).toContain('<html lang="ar-EG" dir="rtl">');
        expect(html).toContain(`<h1>${ar}</h1>`);
        expect(html).toContain(`<title>${ar} · لمّة</title>`);
        expect(html).toContain(`href="mailto:${LAMMA_SUPPORT_EMAIL}"`);
        expect(html).toContain('<time datetime="2027-01-02">');
        expect(html).toContain(`href="/${kind}?lang=en" hreflang="en"`);
        expect(html).not.toContain('noindex');
      },
    );

    it.each(PAGES)(
      '%s reads English for ?lang=en, even from an Arabic browser',
      (kind, _, en) => {
        const html = make().legalPage(kind, 'en', 'ar-EG,ar;q=0.9');
        expect(html).toContain('<html lang="en" dir="ltr">');
        expect(html).toContain(`<h1>${en}</h1>`);
        expect(html).toContain(`href="mailto:${LAMMA_SUPPORT_EMAIL}"`);
        expect(html).toContain(`href="/${kind}?lang=ar-EG" hreflang="ar-EG"`);
      },
    );

    it.each([
      [undefined, 'en-US,en;q=0.9', 'Privacy policy'],
      [undefined, 'fr-FR', 'Privacy policy'],
      [undefined, 'ar-SA', 'سياسة الخصوصية'],
      ['ar', 'en', 'سياسة الخصوصية'],
      ['xx', 'en', 'Privacy policy'],
      [['en', 'ar'], 'ar-EG', 'سياسة الخصوصية'],
    ])('?lang=%p with Accept-Language %p reads %p', (lang, header, title) => {
      expect(make().legalPage('privacy', lang, header)).toContain(
        `<h1>${title}</h1>`,
      );
    });

    it('keeps the chosen language on the links between the pages', () => {
      const html = make().legalPage('privacy', 'en', undefined);
      expect(html).toContain('<a href="/terms?lang=en">Terms of use</a>');
      expect(html).toContain('<a href="/support?lang=en">Help and support</a>');
    });

    it('is shared with its own address and without the app banner, whose app argument would be a path the app does not claim', () => {
      const html = make({
        APP_STORE_URL: 'https://apps.apple.com/app/id42',
        APP_LINK_BASE: 'https://lamma.example',
      }).legalPage('support', 'en', undefined);
      expect(html).not.toContain('apple-itunes-app');
      expect(html).toContain(
        '<meta property="og:url" content="https://lamma.example/support?lang=en">',
      );
    });

    it('gives the deletion steps with the phrase the API accepts', async () => {
      const dto = plainToInstance(DeleteAccountDto, {
        confirmation: DELETE_ACCOUNT_PHRASE,
      });
      expect(await validate(dto)).toEqual([]);
      for (const kind of ['privacy', 'support'] as const)
        for (const lang of ['ar-EG', 'en'])
          expect(make().legalPage(kind, lang, undefined)).toContain(
            `<code class="ltr">${DELETE_ACCOUNT_PHRASE}</code>`,
          );
    });

    it('the terms state the three content rules and credit the Quran text with its link, never naming what the Palestine rule leaves out', () => {
      const index = quranIndex();
      for (const lang of ['ar-EG', 'en']) {
        const html = make().legalPage('terms', lang, undefined);
        expect(html).toContain(
          `<a class="ltr" href="${QURAN_TEXT_CREDIT.url}">tanzil.net</a>`,
        );
        expect(html).toMatch(/الدين هو الإسلام وبس|Religion is Islam only/);
        expect(html).toMatch(/الآية بتتكتب بتشكيلها|written with its tashkil/);
        expect(html).toMatch(/فلسطين وبس|Palestine only/);
      }
      for (const lang of ['ar', 'en'] as const)
        for (const section of LEGAL.terms[lang].sections)
          expect(
            checkContent(
              { description: section.body.flat().join('\n') },
              index,
            ).blocked.filter((hit) => hit.rule === 'palestine'),
          ).toEqual([]);
    });

    it('the privacy page says what Bluetooth sends and that it is not for location', () => {
      const ar = make().legalPage('privacy', 'ar-EG', undefined);
      expect(ar).toContain('اللي بيتبعت هو كود الروم بس');
      expect(ar).toContain('مش بنستخدم البلوتوث عشان نعرف مكانك');
      const en = make().legalPage('privacy', 'en', undefined);
      expect(en).toContain('we do not use Bluetooth to know where you are');
    });

    it('leaves no copy mark unreplaced', () => {
      for (const kind of LEGAL_PAGES)
        for (const lang of ['ar-EG', 'en']) {
          const html = make().legalPage(kind, lang, undefined);
          expect(html).not.toMatch(/\{[a-z]+\}|\*\*/);
        }
    });

    it.each(LEGAL_PAGES)(
      '%s has the same sections in both languages',
      (kind) => {
        const ids = (lang: 'ar' | 'en') =>
          LEGAL[kind][lang].sections.map((s) => s.id);
        expect(ids('ar')).toEqual(ids('en'));
        expect(new Set(ids('ar')).size).toBe(ids('ar').length);
      },
    );

    it('the home page links all three', () => {
      const html = make().homePage(undefined, 'ar-EG');
      expect(html).toContain('<a href="/privacy">سياسة الخصوصية</a>');
      expect(html).toContain('<a href="/terms">شروط الاستخدام</a>');
      expect(html).toContain('<a href="/support">المساعدة والدعم</a>');
    });
  });
});
