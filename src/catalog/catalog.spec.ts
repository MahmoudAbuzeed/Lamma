import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { assertUniqueBankOwners, catalogBankOwners } from './bank-ownership';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { JsonSchemaService } from '../common/schema/json-schema.service';
import { GAMES } from '../games/games';
import { GAME_SETS, setTag } from '../games/sets';
import { bankPool, drawFromBank } from '../quiz/bank-draw';
import {
  attributionOf,
  BANK_MIN_POOL,
  bucketAssetId,
  CATALOG_RENDITIONS,
  catalogAssetId,
  catalogProblems,
  creditRequired,
  loadCatalog,
  loadPolicyKept,
  POLICY_KEPT_PATH,
  stalePolicyKept,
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

  it('accepts only a boolean for the initial premium flag', () => {
    write('gk', quiz({ premium: true }));
    expect(problems()).toEqual([]);
    write('gk', quiz({ premium: 'yes' }));
    expect(problems()).toEqual(['gk: premium must be true or false']);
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
      'flat: a party pack keeps at least half its items without a picture, or is all pictures',
    ]);
  });

  it('accepts a party pack where every question is a picture', () => {
    write(
      'pictures',
      quiz({
        doc: {
          ...quiz().doc,
          items: [typed('a', 'EASY', 'p1'), typed('b', 'HARD', 'p2')],
        },
      }),
      [
        { id: 'p1', source: 'https://x', license: 'CC0' },
        { id: 'p2', source: 'https://y', license: 'CC0' },
      ],
    );
    renditions(catalogAssetId('pictures', 'p1'));
    renditions(catalogAssetId('pictures', 'p2'));
    expect(problems()).toEqual([]);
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

  describe('under the content rules', () => {
    const asking = (text: string, over: Record<string, unknown> = {}) =>
      quiz({
        doc: {
          ...quiz().doc,
          items: [
            { ...typed('a', 'EASY'), prompt: { kind: 'text', text } },
            typed('b', 'HARD'),
          ],
        },
        ...over,
      });
    const keep = (kept: object) => {
      mkdirSync(join(root, 'content/bank'), { recursive: true });
      writeFileSync(join(root, POLICY_KEPT_PATH), JSON.stringify(kept));
    };

    it('refuses a quiz that names Israel, in a question or in its title', () => {
      write('named', asking('ما عاصمة إسرائيل؟', { title: 'مدن إسرائيل' }));
      expect(problems()).toEqual([
        'named: title: names Israel: Lamma knows Palestine only («إسرائيل»)',
        'named: items[0].prompt.text (a): names Israel: Lamma knows Palestine only («إسرائيل»)',
      ]);
    });

    it('refuses a god that is not Allah', () => {
      write('gods', asking('من هو إله البحر عند الإغريق؟'));
      expect(problems()).toEqual([
        expect.stringContaining('names or speaks of a god other than Allah'),
      ]);
    });

    it('wants a reader behind every word that may break a rule', () => {
      write('church', asking('في أي مدينة تقع كنيسة نوتردام؟'));
      expect(problems()).toEqual([
        `church: items[0].prompt.text (a): may be about a religion other than Islam («كنيسة»): reword it, or have a reader keep it in ${POLICY_KEPT_PATH}`,
      ]);
      const reader = { hits: ['other_religion:كنيسة'], why: 'where it stands' };
      keep({ other: { a: reader }, church: { b: reader } });
      expect(problems()).toHaveLength(1);
      keep({ church: { a: reader } });
      expect(problems()).toEqual([]);
      expect(stalePolicyKept(loadCatalog(root), loadPolicyKept(root))).toEqual(
        [],
      );
    });

    it('names what the kept list keeps for nothing', () => {
      write('church', asking('في أي مدينة تقع كنيسة نوتردام؟'));
      keep({
        church: {
          a: { hits: ['other_religion:كنيسة', 'other_religion:دير'], why: '' },
          gone: { hits: ['other_religion:معبد'], why: 'a place' },
        },
        removed: { a: { hits: ['other_religion:معبد'], why: 'a place' } },
      });
      expect(stalePolicyKept(loadCatalog(root), loadPolicyKept(root))).toEqual([
        'church: a no longer has «other_religion:دير»',
        'church: a is kept without a why',
        'church: gone no longer has «other_religion:معبد»',
        'removed: not in the catalogue',
      ]);
    });

    it('retains approval records after an explicit item exclusion', () => {
      write('church', asking('أين يوجد هذا المبنى؟'));
      const approvals = {
        church: { gone: { hits: ['other_religion:كنيسة'], why: 'a place' } },
      };
      keep(approvals);
      expect(
        stalePolicyKept(loadCatalog(root), loadPolicyKept(root), {
          church: { gone: 'Removed under the content rules' },
        }),
      ).toEqual([]);
      expect(loadPolicyKept(root)).toEqual(approvals);
    });

    it('does not let an old approval restore an excluded question', () => {
      write('church', asking('في أي مدينة تقع كنيسة نوتردام؟'));
      keep({
        church: { a: { hits: ['other_religion:كنيسة'], why: 'a place' } },
      });
      expect(
        stalePolicyKept(loadCatalog(root), loadPolicyKept(root), {
          church: { a: 'Removed under the content rules' },
        }),
      ).toEqual(['church: a is excluded but still in the catalogue']);
    });

    it('requires a reason and the correct quiz for an inactive approval', () => {
      write('church', asking('أين يوجد هذا المبنى؟'));
      keep({
        church: { gone: { hits: ['other_religion:كنيسة'], why: 'a place' } },
      });
      const cases: Record<string, Record<string, string>>[] = [
        { church: { gone: '' } },
        { other: { gone: 'Another quiz' } },
      ];
      for (const exclusions of cases) {
        expect(
          stalePolicyKept(loadCatalog(root), loadPolicyKept(root), exclusions),
        ).toEqual(['church: gone no longer has «other_religion:كنيسة»']);
      }
    });

    it('wants an ayah written as the mushaf writes it', () => {
      write('bare', asking('في أي سورة جاء قوله تعالى: «إنا أعطيناك الكوثر»؟'));
      const [problem, ...rest] = problems();
      expect(rest).toEqual([]);
      expect(problem).toMatch(
        /^bare: items\[0\]\.prompt\.text \(a\): write the ayah with its tashkil, as the mushaf does/,
      );
      const vowelled = /«(.+)»\)$/.exec(problem)![1];
      write('bare', asking(vowelled));
      expect(problems()).toEqual([]);
    });

    it('lets no reader keep a quote that is not the mushaf', () => {
      write('misquote', asking('قال تعالى: «هذا كلام ليس من المصحف أبدا»'));
      const before = problems();
      expect(before).toEqual([
        expect.stringContaining('not the wording of the mushaf'),
      ]);
      keep({
        misquote: {
          a: {
            hits: [before[0].replace(/^.*«(.*)».*$/, 'ayah_unmatched:$1')],
            why: 'x',
          },
        },
      });
      expect(problems()).toEqual(before);
    });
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

describe('a question bank in the catalogue', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'lamma-bank-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const LEVELS = ['EASY', 'MEDIUM', 'HARD'];
  const mcq = (id: string, difficulty?: string, over: object = {}) => ({
    id,
    prompt: { kind: 'text', text: `Question ${id}?` },
    input: {
      kind: 'mcq',
      options: ['a', 'b', 'c', 'd'].map((o) => ({
        id: `${id}${o}`,
        text: `Option ${o}`,
      })),
      correctOptionId: `${id}a`,
    },
    ...(difficulty && { difficulty }),
    ...over,
  });
  const pool = (n: number) =>
    Array.from({ length: n }, (_, i) => mcq(`q${i}`, LEVELS[i % 3]));
  const bank = (
    over: Record<string, unknown> = {},
    items: object[] = pool(40),
    settings: object = {},
  ) => ({
    title: 'A topic',
    lang: 'ar-EG',
    format: 'MULTIPLE_CHOICE',
    category: 'miscellaneous',
    difficulty: 'MEDIUM',
    status: 'LAB',
    drawCount: 10,
    doc: {
      version: 1,
      format: 'MULTIPLE_CHOICE',
      settings: {
        defaultInput: 'mcq',
        allowedInputs: ['mcq'],
        shuffleOptions: true,
        ...settings,
      },
      items,
    },
    ...over,
  });

  function problemsOf(q: object, media?: object[]) {
    const dir = join(root, 'content/catalog', 'topic');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'quiz.json'), JSON.stringify(q));
    if (media) writeFileSync(join(dir, 'media.json'), JSON.stringify(media));
    return catalogProblems(loadCatalog(root)[0], root, check);
  }

  it('seeds cleanly and carries the topic tag', () => {
    expect(problemsOf(bank())).toEqual([]);
    expect(loadCatalog(root)[0].tags).toEqual([
      'topic',
      'party',
      'catalog:topic',
    ]);
  });

  it('keeps the topic tag for question banks', () => {
    const { drawCount: _drawCount, ...plain } = bank({ tags: ['topic'] });
    expect(problemsOf(plain)).toEqual([
      'topic: only a question bank (drawCount) carries the topic tag',
    ]);
  });

  it.each([4, 21, 7.5])('refuses a round of %s questions', (drawCount) => {
    expect(problemsOf(bank({ drawCount }))).toEqual([
      'topic: drawCount must be an integer from 5 to 20',
    ]);
  });

  it('needs a pool the Daily Dose and AI packs never pick', () => {
    expect(problemsOf(bank({}, pool(BANK_MIN_POOL - 1)))).toEqual([
      `topic: a question bank needs at least ${BANK_MIN_POOL} questions`,
    ]);
    expect(problemsOf(bank({}, pool(BANK_MIN_POOL)))).toEqual([]);
  });

  it('is multiple choice, text only and asked easy to hard', () => {
    const typedBank = bank({ format: 'CLASSIC' });
    typedBank.doc.format = 'CLASSIC';
    expect(problemsOf(typedBank)).toEqual(
      expect.arrayContaining([
        'topic: a question bank must be MULTIPLE_CHOICE',
      ]),
    );
    expect(problemsOf(bank({}, pool(40), { shuffleItems: true }))).toEqual([
      'topic: a question bank must not set shuffleItems: a round is asked easy to hard',
    ]);
    const tf = pool(40);
    tf[0] = {
      ...tf[0],
      input: { kind: 'true_false', correct: true },
    } as never;
    expect(
      problemsOf(bank({}, tf, { allowedInputs: ['mcq', 'true_false'] })),
    ).toEqual(['topic: item q0: a question bank asks mcq questions only']);
  });

  describe('the pack of a game', () => {
    const photo = (id: string, over: object = {}) => ({
      id,
      prompt: { kind: 'image', mediaId: id },
      input: { kind: 'point_map', correctPoint: { lat: 30, lng: 31 } },
      difficulty: 'EASY',
      ...over,
    });
    const record = (id: string) => ({
      id,
      commons: `File:${id}.jpg`,
      source: `https://commons.wikimedia.org/wiki/File:${id}.jpg`,
      page: `https://commons.wikimedia.org/wiki/File:${id}.jpg`,
      license: 'CC0',
      author: 'Someone',
      credit: 'Someone, CC0, Wikimedia Commons',
      alt: id,
      version: '2020-01-01T00:00:00Z',
      sha1: '1d87821be0129d9bda864c3e309986febd552ac9',
      width: 800,
      height: 600,
      bytes: { 800: 1000, thumb: 100 },
    });
    const ids = Array.from({ length: 40 }, (_, i) => `g${i}`);
    const game = (items: object[], over: object = {}) => ({
      ...bank({ game: 'where-is-it', status: 'UNLISTED', format: 'MAP' }),
      doc: {
        version: 1,
        format: 'MAP',
        settings: { defaultInput: 'point_map', allowedInputs: ['point_map'] },
        mapAssetId: 'map-world',
        regions: [],
        items,
      },
      ...over,
    });
    const problems = (items: object[], over: object = {}) =>
      problemsOf(game(items, over), ids.map(record));

    it('seeds cleanly, tagged as the game and not as a topic', () => {
      expect(problems(ids.map((id) => photo(id)))).toEqual([]);
      expect(loadCatalog(root)[0].tags).toEqual([
        'game:where-is-it',
        'catalog:topic',
      ]);
    });

    it('is never listed and belongs to a game we have', () => {
      const items = ids.map((id) => photo(id));
      expect(problems(items, { status: 'LAB' })).toEqual([
        'topic: a game pack is UNLISTED: it opens from the games shelf',
      ]);
      expect(problems(items, { game: 'chess' })).toEqual([
        'topic: unknown game chess',
      ]);
    });

    it('shows a picture of its own in every question, asked its game’s way', () => {
      const items: object[] = ids.map((id) => photo(id));
      items[1] = photo('g1', { prompt: { kind: 'image', mediaId: 'g0' } });
      items[2] = photo('g2', { difficulty: undefined });
      expect(problems(items)).toEqual(
        expect.arrayContaining([
          'topic: item g1 shows the same picture as g0',
          'topic: item g2 has no difficulty',
          'topic: media g1 is not shown by any question',
        ]),
      );
    });

    it('needs the files of a picture that only git has', () => {
      const media = ids.map(record);
      expect(
        problemsOf(game(ids.map((id) => photo(id))), [
          { ...media[0], inRepo: true },
          ...media.slice(1),
        ]),
      ).toEqual([
        'topic: media g0 is missing 800.webp',
        'topic: media g0 is missing thumb.webp',
      ]);
    });
  });

  it('has no bonus questions', () => {
    const withExtra = pool(40);
    withExtra[5] = mcq('q5', 'HARD', { extra: true });
    expect(problemsOf(bank({}, withExtra))).toEqual([
      'topic: item q5: a question bank has no extras',
    ]);
  });

  const record = (id: string, commons = `File:${id}.jpg`) => ({
    id,
    commons,
    source: `https://upload.wikimedia.org/${id}.jpg`,
    page: `https://commons.wikimedia.org/wiki/${commons}`,
    license: 'Public domain',
    alt: `what ${id} shows`,
    version: '2020-01-01T00:00:00Z',
    sha1: 'a'.repeat(40),
    width: 800,
    height: 533,
    bytes: { '800': 40_000, thumb: 4_000 },
  });
  const pictured = (id: string, difficulty: string, mediaId: string) =>
    mcq(id, difficulty, {
      prompt: { kind: 'image', mediaId, text: 'The flag of which country?' },
    });

  it('shows pictures kept in the media bucket, under their Commons file', () => {
    const items = pool(40);
    items[0] = pictured('q0', 'EASY', 'flag-jp');
    items[1] = pictured('q1', 'MEDIUM', 'flag-pe');
    expect(
      problemsOf(bank({}, items), [record('flag-jp'), record('flag-pe')]),
    ).toEqual([]);
    const entry = loadCatalog(root)[0];
    expect(entry.doc.media).toEqual([
      { id: 'p1', assetId: bucketAssetId('File:flag-jp.jpg'), kind: 'image' },
      { id: 'p2', assetId: bucketAssetId('File:flag-pe.jpg'), kind: 'image' },
    ]);
    expect(bucketAssetId('File:flag-jp.jpg')).toMatch(
      /^cat-commons-[0-9a-f]{10}$/,
    );
  });

  it('needs the whole record of a bucket picture, and no files in git', () => {
    const items = pool(40);
    items[0] = pictured('q0', 'EASY', 'pic');
    expect(
      problemsOf(bank({}, items), [
        { id: 'pic', source: 'https://x/pic.png', license: 'CC0' },
      ]),
    ).toEqual([
      'topic: media pic must name its Wikimedia Commons file',
      'topic: media pic has no Commons version and sha1 (content:bank assemble writes them)',
      'topic: media pic has no renditions (run content:media build)',
      'topic: media pic has no alt: say what the picture shows',
    ]);
  });

  it('keeps pictures in the question, never in the options', () => {
    const items = pool(40);
    items[0] = mcq('q0', 'EASY', {
      input: {
        kind: 'mcq',
        options: [
          { id: 'q0a', text: 'A', mediaId: 'pic' },
          { id: 'q0b', text: 'B' },
        ],
        correctOptionId: 'q0a',
      },
    });
    expect(problemsOf(bank({}, items), [record('pic')])).toEqual([
      'topic: item q0: a bank question is text, or a picture with text options',
      'topic: media pic is not shown by any question',
    ]);
  });

  it('keeps pictures to a share of each level, each shown once', () => {
    // 13 hard questions: two pictures are more than 15% of them.
    const items = pool(40);
    items[2] = pictured('q2', 'HARD', 'a');
    items[5] = pictured('q5', 'HARD', 'b');
    items[0] = pictured('q0', 'EASY', 'c');
    items[3] = pictured('q3', 'EASY', 'c');
    expect(
      problemsOf(bank({}, items), [record('a'), record('b'), record('c')]),
    ).toEqual([
      'topic: item q3 shows the same picture as q0',
      "topic: at most 15% of a bank's HARD questions show a picture; it has 2 of 13",
    ]);
  });

  it('checks a pool past the schema cap of 500 a slice at a time', () => {
    const big = Array.from({ length: 620 }, (_, i) =>
      mcq(`q${i}`, LEVELS[i % 3]),
    );
    expect(problemsOf(bank({}, big))).toEqual([]);
    big[555] = {
      ...big[555],
      prompt: { kind: 'text', text: 'x'.repeat(5000) },
    };
    expect(problemsOf(bank({}, big))).toEqual([
      expect.stringMatching(/^topic: schema \/items\/555\/prompt\/text /),
    ]);
  });

  it('gives every question a level and keeps each level present', () => {
    const unlabelled = pool(40);
    unlabelled[3] = mcq('q3');
    expect(problemsOf(bank({}, unlabelled))).toEqual([
      'topic: item q3 has no difficulty',
    ]);
    const lopsided = Array.from({ length: 40 }, (_, i) =>
      mcq(`q${i}`, i < 3 ? 'HARD' : i % 2 ? 'EASY' : 'MEDIUM'),
    );
    expect(problemsOf(bank({}, lopsided))).toEqual([
      'topic: a question bank keeps at least 10% of its questions HARD; it has 3 of 40',
    ]);
    expect(problemsOf(bank({ premium: true }, lopsided))).toEqual([]);
  });

  it('asks no question twice', () => {
    const twice = pool(40);
    twice[9] = {
      ...mcq('q9', 'EASY'),
      prompt: { kind: 'text', text: 'QUESTION q2?' },
    };
    expect(problemsOf(bank({}, twice))).toEqual([
      'topic: item q9 asks the same question as q2',
    ]);
    const riddles = pool(40);
    const riddle = (i: number, emoji: string) => {
      riddles[i] = {
        ...riddles[i],
        prompt: { kind: 'text', text: `Which film is this? ${emoji}` },
      };
    };
    riddle(2, '🚢🧊');
    riddle(9, '👑🦁');
    riddle(12, '🚢🧊');
    expect(problemsOf(bank({}, riddles))).toEqual([
      'topic: item q12 asks the same question as q2',
    ]);
  });
});

describe('the launch catalogue in content/catalog', () => {
  const root = resolve(__dirname, '../..');
  const entries = loadCatalog(root);

  it('has quizzes', () => {
    expect(entries.length).toBeGreaterThan(0);
  });

  it('never publishes the same question ID in different topic banks', () => {
    expect(() =>
      assertUniqueBankOwners(catalogBankOwners(entries)),
    ).not.toThrow();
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
      // A question bank is never the daily quiz, so it does not fill the month.
      const daily = mine.filter((e) => e.file.drawCount == null);
      expect({ lang, quizzes: daily.length }).toEqual({
        lang,
        quizzes: Math.max(daily.length, want.quizzes),
      });
      expect(
        mine.filter((e) => e.file.status === 'FEATURED').length,
      ).toBeGreaterThanOrEqual(want.featured);
      expect(
        mine.filter((e) => e.tags.includes('party')).length,
      ).toBeGreaterThanOrEqual(want.party);
    }
  });

  it('gives every topic a pool worth coming back to', () => {
    // A round is ten questions and a player meets a question three times at
    // most: 300 questions are thirty rounds before anything repeats.
    const topics = entries.filter(
      (e) => e.file.drawCount != null && !e.file.premium && !e.file.game,
    );
    const thin = topics
      .filter((e) => e.doc.items.length < 300)
      .map((e) => `${e.slug}: ${e.doc.items.length}`);
    expect(thin).toEqual([]);
    expect(topics.length).toBeGreaterThanOrEqual(50);
  });

  it('has one pack for every game that plays one, big enough for ten rounds', () => {
    const packs = entries.filter((e) => e.file.game && !e.file.set);
    expect(packs.map((e) => e.file.game).sort()).toEqual(
      GAMES.map((g) => g.key).sort(),
    );
    for (const e of packs) {
      expect(e.doc.items.length).toBeGreaterThanOrEqual(100);
      expect(e.tags).not.toContain('topic');
      expect(e.tags).not.toContain('party');
    }
  });

  it('has one pack for every extra set of such a game, premium and its own', () => {
    const packs = entries.filter((e) => e.file.set);
    const wanted = GAME_SETS.filter((s) => GAMES.some((g) => g.key === s.game));
    expect(packs.map((e) => `${e.file.game}:${e.file.set}`).sort()).toEqual(
      wanted.map((s) => `${s.game}:${s.key}`).sort(),
    );
    for (const e of packs) {
      expect(e.file.premium).toBe(true);
      expect(e.tags).toContain(setTag(e.file.set!));
      // Three rounds of ten before a picture comes back.
      expect(e.doc.items.length).toBeGreaterThanOrEqual(40);
    }
    // One country: a pin on the wrong side of it earns nothing.
    const egypt = packs.find((e) => e.file.set === 'egypt')!;
    for (const i of egypt.doc.items) {
      expect(i.input.tolerance?.km).toBe(400);
      const { lat, lng } = i.input.correctPoint!;
      expect(lat > 21.9 && lat < 31.7 && lng > 24.6 && lng < 36.9).toBe(true);
    }
  });

  it('plays every premium pack a round at a time, new questions first', () => {
    const premium = entries.filter((e) => e.file.premium);
    expect(premium.length).toBeGreaterThanOrEqual(10);
    for (const e of premium) {
      const n = e.file.drawCount!;
      expect({ slug: e.slug, n }).toEqual({ slug: e.slug, n: 10 });
      const pool = bankPool(e.doc, e.file.difficulty ?? 'MEDIUM');
      const seen: Record<string, number> = {};
      for (let round = 0; round < Math.floor(pool.length / n); round++) {
        const ids = drawFromBank(pool, seen, n);
        expect(ids).toHaveLength(n);
        for (const id of ids) {
          expect(seen[id]).toBeUndefined();
          seen[id] = 1;
        }
      }
      // A set of a game may keep a few for the round after: no odd one is lost.
      expect(Object.keys(seen)).toHaveLength(
        e.file.set ? pool.length - (pool.length % n) : pool.length,
      );
    }
  });

  it('keeps no bank the content rules retired', () => {
    const manifest = JSON.parse(
      readFileSync(resolve(root, 'content/bank/topics.json'), 'utf8'),
    ) as { topics: { slug: string; retired?: boolean }[] };
    const retired = manifest.topics.filter((t) => t.retired).map((t) => t.slug);
    expect(retired).toContain('topic-greek-mythology');
    expect(
      entries.map((e) => e.slug).filter((slug) => retired.includes(slug)),
    ).toEqual([]);
  });

  it('keeps approvals for present signs or documented item exclusions', () => {
    const manifest = JSON.parse(
      readFileSync(resolve(root, 'content/bank/topics.json'), 'utf8'),
    ) as {
      exclude?: Record<string, string>;
      topics: { slug: string; exclude?: Record<string, string> }[];
    };
    const excluded = Object.fromEntries(
      manifest.topics.map((topic) => [
        topic.slug,
        { ...manifest.exclude, ...topic.exclude },
      ]),
    );
    expect(stalePolicyKept(entries, loadPolicyKept(root), excluded)).toEqual(
      [],
    );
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
