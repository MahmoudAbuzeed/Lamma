import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { JsonSchemaService } from '../common/schema/json-schema.service';
import {
  attributionOf,
  CATALOG_RENDITIONS,
  catalogAssetId,
  catalogProblems,
  creditRequired,
  loadCatalog,
} from './catalog';

const schema = new JsonSchemaService();
const check = (doc: unknown) => schema.validate('quiz-document', doc);

const typed = (id: string, difficulty: string, mediaId?: string) => ({
  id,
  prompt: mediaId
    ? { kind: 'image', mediaId, text: 'Q?' }
    : { kind: 'text', text: `Question ${id}` },
  input: { kind: 'typed' },
  answer: { canonical: `answer ${id}` },
  difficulty,
});

const quiz = (over: Record<string, unknown> = {}) => ({
  title: 'A quiz',
  lang: 'ar-EG',
  format: 'CLASSIC',
  category: 'miscellaneous',
  tags: ['party'],
  difficulty: 'MEDIUM',
  status: 'LAB',
  doc: {
    version: 1,
    format: 'CLASSIC',
    settings: {
      defaultInput: 'typed',
      allowedInputs: ['typed'],
      layout: 'paged',
    },
    items: [typed('a', 'EASY'), typed('b', 'HARD')],
  },
  ...over,
});

describe('catalogue', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'lamma-catalog-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function write(slug: string, q: object, media?: object[]) {
    const dir = join(root, 'content/catalog', slug);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'quiz.json'), JSON.stringify(q));
    if (media) writeFileSync(join(dir, 'media.json'), JSON.stringify(media));
  }

  function renditions(assetId: string, skip?: string) {
    const dir = join(root, 'content/media', assetId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'meta.json'),
      JSON.stringify({
        width: 10,
        height: 10,
        bytes: { '1600': 1, '800': 1, thumb: 1 },
        sha256: 'x',
      }),
    );
    for (const r of CATALOG_RENDITIONS)
      if (r !== skip) writeFileSync(join(dir, `${r}.webp`), 'x');
  }

  const problems = () => catalogProblems(loadCatalog(root)[0], root, check);

  it('is empty without a content folder', () => {
    expect(loadCatalog(root)).toEqual([]);
  });

  it('accepts a valid party pack and tags it with its slug', () => {
    write('gk', quiz());
    const [entry] = loadCatalog(root);
    expect(entry.tags).toEqual(['party', 'catalog:gk']);
    expect(problems()).toEqual([]);
  });

  it('sends pictures under neutral ids, without alt text, with hashed asset ids', () => {
    write(
      'pics',
      quiz({
        tags: [],
        doc: { ...quiz().doc, items: [typed('a', 'EASY', 'p1')] },
      }),
      [
        {
          id: 'p1',
          source: 'https://x',
          license: 'Public domain',
          alt: 'A picture',
        },
      ],
    );
    renditions(catalogAssetId('pics', 'p1'));
    const [entry] = loadCatalog(root);
    expect(entry.doc.media).toEqual([
      { id: 'p1', assetId: catalogAssetId('pics', 'p1'), kind: 'image' },
    ]);
    expect(catalogAssetId('pics', 'p1')).toMatch(/^cat-pics-[0-9a-f]{10}$/);
    expect(problems()).toEqual([]);
  });

  it('renames every reference to a picture, so no id names the answer', () => {
    write(
      'flags',
      quiz({
        tags: [],
        doc: { ...quiz().doc, items: [typed('a', 'EASY', 'flag-jp')] },
      }),
      [
        {
          id: 'flag-jp',
          source: 'https://x',
          license: 'Public domain',
          alt: 'Japan',
        },
      ],
    );
    renditions(catalogAssetId('flags', 'flag-jp'));
    const [entry] = loadCatalog(root);
    expect(JSON.stringify(entry.doc)).not.toMatch(/flag-jp|Japan/);
    expect(entry.doc.items[0].prompt.mediaId).toBe('p1');
    expect(problems()).toEqual([]);
  });

  it('wants Western digits in a title', () => {
    write('gk', quiz({ title: 'معلومات عامة ٢' }));
    expect(problems()).toEqual([
      'gk: write the title with Western digits, as the app does',
    ]);
  });

  it('names a picture with no renditions, a missing rendition, a missing licence and a bad cover', () => {
    write(
      'pics',
      quiz({
        tags: [],
        cover: 'nope',
        doc: {
          ...quiz().doc,
          items: [typed('a', 'EASY', 'p1'), typed('b', 'EASY', 'p2')],
        },
      }),
      [
        { id: 'p1', source: 'https://x', license: '' },
        { id: 'p2', source: 'https://y', license: 'CC0' },
      ],
    );
    renditions(catalogAssetId('pics', 'p2'), 'thumb');
    expect(problems()).toEqual([
      'pics: media p1 has no licence',
      'pics: media p1 has no renditions (run tools/content/fetch-media.ts)',
      'pics: media p2 is missing thumb.webp',
      'pics: cover nope is not in media.json',
    ]);
  });

  it('asks for a credit where the licence does', () => {
    write(
      'cc',
      quiz({
        tags: [],
        doc: { ...quiz().doc, items: [typed('a', 'EASY', 'p1')] },
      }),
      [{ id: 'p1', source: 'https://x', license: 'CC BY-SA 4.0' }],
    );
    renditions(catalogAssetId('cc', 'p1'));
    expect(problems()).toEqual([
      'cc: media p1 (CC BY-SA 4.0) needs a credit or an author',
    ]);
  });

  it('keeps party packs playable in a party', () => {
    write(
      'mapparty',
      quiz({ format: 'MAP', doc: { ...quiz().doc, format: 'MAP' } }),
    );
    expect(problems()).toContain(
      'mapparty: a party pack must be CLASSIC or MULTIPLE_CHOICE',
    );
  });

  it('asks a CLASSIC party pack one question at a time', () => {
    const doc = quiz().doc;
    write(
      'listparty',
      quiz({ doc: { ...doc, settings: { ...doc.settings, layout: 'list' } } }),
    );
    expect(problems()).toEqual([
      "listparty: a CLASSIC party pack asks its questions one at a time (settings.layout 'paged')",
    ]);
  });

  it('wants mixed difficulty and mostly text questions in a party pack', () => {
    write(
      'flat',
      quiz({
        doc: {
          ...quiz().doc,
          items: [
            typed('a', 'EASY', 'p1'),
            typed('b', 'EASY', 'p2'),
            typed('c', 'EASY'),
          ],
        },
      }),
      [
        { id: 'p1', source: 'https://x', license: 'CC0' },
        { id: 'p2', source: 'https://y', license: 'CC0' },
      ],
    );
    renditions(catalogAssetId('flat', 'p1'));
    renditions(catalogAssetId('flat', 'p2'));
    expect(problems()).toEqual([
      'flat: a party pack needs items of mixed difficulty',
      'flat: a party pack keeps at least half its items without a picture',
    ]);
  });

  it('refuses a slot whose prompt is the answer picked on screen', () => {
    const slot = (id: string, text: string, poolOptionId: string) => ({
      id,
      prompt: { kind: 'text', text },
      input: { kind: 'tap_region' },
      poolOptionId,
    });
    write(
      'key',
      quiz({
        format: 'CLICKABLE',
        tags: [],
        doc: {
          version: 1,
          format: 'CLICKABLE',
          settings: {
            defaultInput: 'tap_region',
            allowedInputs: ['tap_region'],
          },
          pool: [
            { id: 'p1', text: 'مصر' },
            { id: 'p2', text: 'السودان' },
          ],
          items: [
            slot('c1', 'مَصر', 'p1'),
            slot('c2', 'عاصمتها الخرطوم', 'p2'),
          ],
        },
      }),
    );
    expect(problems()).toEqual([
      'key: item c1 shows its own answer as its prompt; give a clue instead',
    ]);
  });

  it('refuses a multiple-choice question that asks its own right option', () => {
    write(
      'mcq',
      quiz({
        format: 'MULTIPLE_CHOICE',
        tags: [],
        doc: {
          version: 1,
          format: 'MULTIPLE_CHOICE',
          settings: { defaultInput: 'mcq', allowedInputs: ['mcq'] },
          items: [
            {
              id: 'q1',
              prompt: { kind: 'text', text: 'Paris' },
              input: {
                kind: 'mcq',
                options: [
                  { id: 'a', text: 'Paris' },
                  { id: 'b', text: 'Rome' },
                ],
                correctOptionId: 'a',
              },
            },
          ],
        },
      }),
    );
    expect(problems()).toEqual([
      'mcq: item q1 shows its own answer as its prompt; give a clue instead',
    ]);
  });

  it('runs the schema and the semantic checks, and keeps media out of quiz.json', () => {
    write(
      'bad',
      quiz({
        lang: 'fr',
        doc: {
          ...quiz().doc,
          media: [],
          items: [{ ...typed('a', 'EASY'), answer: undefined, typo: 1 }],
        },
      }),
    );
    const out = problems();
    expect(out).toContain('bad: unknown lang fr');
    expect(out).toContain(
      'bad: doc.media comes from media.json; remove it from quiz.json',
    );
    expect(out.some((p) => p.startsWith('bad: schema '))).toBe(true);
  });

  it('knows which licences need a credit, and writes one from the author', () => {
    expect(creditRequired('CC BY 4.0')).toBe(true);
    expect(creditRequired('CC-BY-SA-3.0')).toBe(true);
    expect(creditRequired('CC0')).toBe(false);
    expect(creditRequired('Public domain')).toBe(false);
    expect(
      attributionOf({
        id: 'a',
        source: '',
        license: 'CC BY 4.0',
        author: 'Jane',
      }),
    ).toBe('Jane, CC BY 4.0');
    expect(
      attributionOf({
        id: 'a',
        source: '',
        license: 'Public domain',
        author: 'Jane',
      }),
    ).toBeNull();
    expect(
      attributionOf({
        id: 'a',
        source: '',
        license: 'CC0',
        credit: 'x'.repeat(300),
      }),
    ).toHaveLength(200);
  });
});

describe('the launch catalogue in content/catalog', () => {
  const root = resolve(__dirname, '../..');
  const entries = loadCatalog(root);

  it('has quizzes', () => {
    expect(entries.length).toBeGreaterThan(0);
  });

  it.each(entries.map((e) => [e.slug, e] as const))(
    '%s seeds cleanly',
    (_slug, entry) => {
      expect(catalogProblems(entry, root, check)).toEqual([]);
    },
  );

  it('fills every listing at launch in each language', () => {
    // The daily quiz wants a month of quizzes per language (it repeats the oldest
    // when short); discover shows ten FEATURED; a party played whole draws its
    // finale from other quizzes of its category, format and language.
    const minimum: Record<
      string,
      { quizzes: number; featured: number; party: number }
    > = {
      'ar-EG': { quizzes: 30, featured: 8, party: 10 },
      ar: { quizzes: 10, featured: 5, party: 4 },
      en: { quizzes: 10, featured: 5, party: 4 },
    };
    for (const [lang, want] of Object.entries(minimum)) {
      const mine = entries.filter((e) => e.file.lang === lang);
      expect({ lang, quizzes: mine.length }).toEqual({
        lang,
        quizzes: Math.max(mine.length, want.quizzes),
      });
      expect(
        mine.filter((e) => e.file.status === 'FEATURED').length,
      ).toBeGreaterThanOrEqual(want.featured);
      expect(
        mine.filter((e) => e.tags.includes('party')).length,
      ).toBeGreaterThanOrEqual(want.party);
    }
  });

  it('never reuses a slug across languages or titles twice in one language', () => {
    const seen = new Set<string>();
    for (const e of entries) {
      const key = `${e.file.lang}:${e.file.title}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
  });
});
