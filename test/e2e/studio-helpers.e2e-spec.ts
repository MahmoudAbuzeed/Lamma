import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, client, signUp } from '../kit/actors';
import {
  expectCoded,
  quizDocumentErrors,
  uploadImage,
} from '../kit/quiz-studio';
import { VOICES } from '../../src/tts/voices';

export const COVERS = [
  'GET /studio/voices',
  'POST /studio/aliases',
  'POST /studio/grid/slots',
  'POST /studio/grid/clues',
  'POST /studio/images/{mediaId}/suggest',
  'POST /studio/imports/parse',
  'POST /studio/imports/document',
  'POST /studio/imports/photo',
  'POST /studio/imports/voice',
  'POST /studio/tts',
];

type Json = Record<string, any>;
const UNKNOWN_UUID = '00000000-0000-4000-8000-000000000000';
const PASTE =
  'مصر\tالقاهرة\nالسعودية - الرياض\nلبنان: بيروت; بيروت الكبرى\nالأردن | عمّان';
const CSV =
  'question,options,correct\nأكبر كوكب؟,المريخ;المشتري;الزهرة,المشتري\nأقرب كوكب للشمس؟,عطارد;الأرض,عطارد\n';
// A 1x1 PNG: the photo route only forwards it to the vision model.
const PNG_1PX =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe('studio helpers (e2e)', () => {
  let t: TestApp;
  let creator: Actor;
  let other: Actor;
  const as = (who: Actor | object) => client(t, who);

  beforeAll(async () => {
    t = await createTestApp();
    creator = await signUp(t);
    other = await signUp(t);
  });
  afterAll(() => t.close());
  beforeEach(() => resetThrottles(t));
  afterEach(() => t.ai.respondWith(null));

  describe('POST /studio/aliases', () => {
    const items = [
      { id: 'a', canonical: 'عبد الله' },
      { id: 'b', canonical: 'The Godfather (1972)' },
      { id: 'c', canonical: 'القاهرة', aliases: ['كايرو'] },
    ];
    const sug = (body: Json, id: string): Json[] =>
      body.items.find((i: Json) => i.id === id)?.suggestions ?? [];

    it('suggests rule-based variants without the AI', async () => {
      const res = await as(creator).post('/studio/aliases', {
        lang: 'ar-EG',
        items,
      });
      expect(res.status).toBe(201);
      expect(res.body.ai).toBe(false);
      expect(
        sug(res.body, 'a').some(
          (x) => x.text === 'عبدالله' && x.source === 'rule',
        ),
      ).toBe(true);
      expect(sug(res.body, 'b').some((x) => x.text === 'The Godfather')).toBe(
        true,
      );
      expect(sug(res.body, 'c').some((x) => x.source === 'rule')).toBe(false);
      expect(res.body.items.map((i: Json) => i.canonical)).toEqual(
        items.map((i) => i.canonical),
      );
    });

    it('adds AI suggestions when the AI is on, deduplicated against existing ones', async () => {
      t.ai.respondWith(() => ({
        items: [
          { id: 'c', aliases: ['Cairo', 'كايرو', 'Al Qahira'] },
          { id: 'zz', aliases: ['ignored'] },
        ],
      }));
      const res = await as(creator).post('/studio/aliases', { items });
      expect(res.body.ai).toBe(true);
      const c = sug(res.body, 'c');
      expect(c.filter((x) => x.source === 'ai').map((x) => x.text)).toEqual([
        'Cairo',
        'Al Qahira',
      ]);
      expect(JSON.stringify(res.body)).not.toContain('ignored');
    });

    it('falls back to the rules when the AI reply is unusable, and skips it on request', async () => {
      t.ai.respondWith(() => 'not json at all');
      const broken = await as(creator).post('/studio/aliases', { items });
      expect(broken.status).toBe(201);
      expect(broken.body.ai).toBe(true);
      expect(sug(broken.body, 'a').every((x) => x.source === 'rule')).toBe(
        true,
      );
      t.ai.respondWith(() => ({ items: [{ id: 'a', aliases: ['Abdullah'] }] }));
      const off = await as(creator).post('/studio/aliases', {
        items,
        useAi: false,
      });
      expect(off.body.ai).toBe(false);
      expect(sug(off.body, 'a').some((x) => x.text === 'Abdullah')).toBe(false);
    });

    it('names items without an id', async () => {
      const res = await as(creator).post('/studio/aliases', {
        items: [{ canonical: 'x' }, { canonical: 'y' }],
      });
      expect(res.body.items.map((i: Json) => i.id)).toEqual([
        'item-1',
        'item-2',
      ]);
    });

    it('validates the body and needs a token', async () => {
      for (const bad of [
        { items: [] },
        { items: [{ id: 'a' }] },
        { items, nope: 1 },
        { items, lang: 'xx' },
      ])
        expectCoded(
          await as(creator).post('/studio/aliases', bad),
          400,
          'VALIDATION',
        );
      expectCoded(
        await as({}).post('/studio/aliases', { items }),
        401,
        'UNAUTHORIZED',
      );
    });
  });

  describe('POST /studio/grid/slots', () => {
    it('numbers a crossword layout', async () => {
      const res = await as(creator).post('/studio/grid/slots', {
        rows: 3,
        cols: 3,
        cells: [{ row: 1, col: 1, block: true }],
      });
      expect(res.status).toBe(201);
      expect(res.body.numbers.map((n: Json) => n.number)).toEqual([1, 2, 3]);
      expect(res.body.slots).toHaveLength(4);
      expect(
        res.body.slots.map((s: Json) => `${s.number}${s.direction[0]}`).sort(),
      ).toEqual(['1a', '1d', '2d', '3a']);
    });

    it('validates the body and needs a token', async () => {
      for (const bad of [
        { rows: 1, cols: 3, cells: [] },
        { rows: 3, cols: 31, cells: [] },
        { rows: 3, cols: 3, cells: [{ row: 30, col: 0 }] },
        { rows: 3, cols: 3, cells: [], nope: 1 },
      ])
        expectCoded(
          await as(creator).post('/studio/grid/slots', bad),
          400,
          'VALIDATION',
        );
      expectCoded(
        await as({}).post('/studio/grid/slots', {
          rows: 3,
          cols: 3,
          cells: [],
        }),
        401,
        'UNAUTHORIZED',
      );
    });
  });

  describe('POST /studio/grid/clues', () => {
    const body = {
      lang: 'ar-EG',
      words: [
        { id: 'w1', answer: 'القاهرة' },
        { id: 'w2', answer: 'النيل' },
      ],
    };

    it('answers 503 without the AI', async () => {
      expectCoded(
        await as(creator).post('/studio/grid/clues', body),
        503,
        'AI_UNAVAILABLE',
      );
    });

    it('returns one trimmed clue per known word', async () => {
      t.ai.respondWith(() => ({
        clues: [
          { id: 'w1', clue: '  عاصمة مصر  ' },
          { id: 'w2', clue: 'x'.repeat(300) },
          { id: 'w9', clue: 'unknown word' },
          { id: 'w1', clue: 42 },
        ],
      }));
      const res = await as(creator).post('/studio/grid/clues', {
        ...body,
        theme: 'Egypt',
      });
      expect(res.status).toBe(201);
      expect(res.body.clues).toEqual([
        { id: 'w1', clue: 'عاصمة مصر' },
        { id: 'w2', clue: 'x'.repeat(200) },
      ]);
      expect(res.body.usage).toEqual(
        expect.objectContaining({ model: expect.any(String) }),
      );
      expect(JSON.parse(t.ai.calls[t.ai.calls.length - 1].user)).toEqual(
        expect.objectContaining({ lang: 'ar-EG', theme: 'Egypt' }),
      );
    });

    it('validates the body and needs a token', async () => {
      for (const bad of [
        { words: [] },
        { words: [{ id: 'w1' }] },
        { ...body, nope: 1 },
      ])
        expectCoded(
          await as(creator).post('/studio/grid/clues', bad),
          400,
          'VALIDATION',
        );
      expectCoded(
        await as({}).post('/studio/grid/clues', body),
        401,
        'UNAUTHORIZED',
      );
    });
  });

  describe('POST /studio/images/{mediaId}/suggest', () => {
    let assetId: string;

    beforeAll(async () => {
      const up = await uploadImage(t, creator);
      assetId = up.assetId;
      expect(up.asset.status).toBe('READY');
      expect(['ok', 'skipped']).toContain(up.asset.moderation?.status);
    });

    it('answers 503 without the AI', async () => {
      expectCoded(
        await as(creator).post(`/studio/images/${assetId}/suggest`, {
          lang: 'ar-EG',
        }),
        503,
        'AI_UNAVAILABLE',
      );
    });

    it('suggests an item from the image, clamping what the model returns', async () => {
      t.ai.respondWith(() => ({
        subject: 'Blue square',
        answer: 'مربع أزرق',
        aliases: Array.from({ length: 12 }, (_, i) => `a${i}`),
        tags: ['color'],
        prompt: 'What is this?',
        decoys: ['red', 'green', 'yellow'],
        confidence: 7,
      }));
      const res = await as(creator).post(`/studio/images/${assetId}/suggest`, {
        lang: 'en',
        context: 'colors quiz',
      });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        subject: 'Blue square',
        answer: 'مربع أزرق',
        aliases: Array.from({ length: 10 }, (_, i) => `a${i}`),
        tags: ['color'],
        prompt: 'What is this?',
        decoys: ['red', 'green', 'yellow'],
        confidence: 1,
        notes: null,
        usage: expect.any(Object),
      });
      const call = t.ai.calls[t.ai.calls.length - 1];
      expect(call.images).toHaveLength(1);
      expect(JSON.parse(call.user)).toEqual({
        lang: 'en',
        context: 'colors quiz',
      });
    });

    it("refuses someone else's asset and unknown ids", async () => {
      t.ai.respondWith(() => ({ answer: 'x' }));
      expectCoded(
        await as(other).post(`/studio/images/${assetId}/suggest`, {}),
        403,
        'NOT_MEDIA_OWNER',
      );
      expectCoded(
        await as(creator).post(`/studio/images/${UNKNOWN_UUID}/suggest`, {}),
        404,
        'MEDIA_NOT_FOUND',
      );
    });

    it('validates the id and body and needs a token', async () => {
      expectCoded(
        await as(creator).post('/studio/images/not-a-uuid/suggest', {}),
        400,
        'VALIDATION',
      );
      expectCoded(
        await as(creator).post(`/studio/images/${assetId}/suggest`, {
          nope: 1,
        }),
        400,
        'VALIDATION',
      );
      expectCoded(
        await as({}).post(`/studio/images/${assetId}/suggest`, {}),
        401,
        'UNAUTHORIZED',
      );
    });
  });

  describe('imports: parse and document', () => {
    it('parses a pasted list into CLASSIC candidates', async () => {
      const res = await as(creator).post('/studio/imports/parse', {
        text: PASTE,
      });
      expect(res.status).toBe(201);
      expect(res.body.suggestedFormat).toBe('CLASSIC');
      expect(res.body.items).toHaveLength(4);
      expect(res.body.items[0]).toEqual({
        prompt: 'مصر',
        answer: 'القاهرة',
        aliases: [],
      });
      expect(res.body.items[2]).toEqual({
        prompt: 'لبنان',
        answer: 'بيروت',
        aliases: ['بيروت الكبرى'],
      });
    });

    it('parses CSV into MULTIPLE_CHOICE candidates, by kind or by its header', async () => {
      for (const body of [{ kind: 'csv', text: CSV }, { text: CSV }]) {
        const res = await as(creator).post('/studio/imports/parse', body);
        expect(res.body.suggestedFormat).toBe('MULTIPLE_CHOICE');
        expect(res.body.items).toHaveLength(2);
        expect(res.body.items[0]).toMatchObject({
          prompt: 'أكبر كوكب؟',
          answer: 'المشتري',
          options: ['المريخ', 'المشتري', 'الزهرة'],
          correctIndex: 1,
        });
      }
    });

    it('turns candidates into a schema-valid CLASSIC or MULTIPLE_CHOICE document', async () => {
      const parsed = await as(creator).post('/studio/imports/parse', {
        text: PASTE,
      });
      const classic = await as(creator).post('/studio/imports/document', {
        items: parsed.body.items,
        format: 'CLASSIC',
      });
      expect(classic.status).toBe(201);
      expect(classic.body.format).toBe('CLASSIC');
      expect(classic.body.items).toHaveLength(4);
      expect(classic.body.items[2].answer.aliases).toHaveLength(1);
      expect(classic.body.settings.timeLimitSec).toBe(60);
      expect(quizDocumentErrors(classic.body)).toEqual([]);

      const csv = await as(creator).post('/studio/imports/parse', {
        kind: 'csv',
        text: CSV,
      });
      const mcq = await as(creator).post('/studio/imports/document', {
        items: csv.body.items,
        format: 'MULTIPLE_CHOICE',
      });
      expect(mcq.body.items).toHaveLength(2);
      expect(mcq.body.items[0].input).toEqual({
        kind: 'mcq',
        options: [
          { id: 'i1o1', text: 'المريخ' },
          { id: 'i1o2', text: 'المشتري' },
          { id: 'i1o3', text: 'الزهرة' },
        ],
        correctOptionId: 'i1o2',
      });
      expect(quizDocumentErrors(mcq.body)).toEqual([]);

      const fallback = await as(creator).post('/studio/imports/document', {
        items: parsed.body.items,
      });
      expect(fallback.body.format).toBe('CLASSIC');
    });

    it('import → draft → publish', async () => {
      const parsed = await as(creator).post('/studio/imports/parse', {
        text: PASTE,
      });
      const doc = await as(creator).post('/studio/imports/document', {
        items: parsed.body.items,
        format: 'CLASSIC',
      });
      const draft = await as(creator).post('/studio/quizzes', {
        title: 'عواصم من الاستيراد',
        format: 'CLASSIC',
        lang: 'ar-EG',
        doc: doc.body,
      });
      expect(draft.status).toBe(201);
      const cats = (await as({}).get('/categories')).body as Json[];
      const geo = cats.find((c) => c.slug === 'geography')!;
      const arab = geo.subcategories.find((s: Json) => s.slug === 'arab-world');
      const saved = await as(creator).put(
        `/studio/quizzes/${draft.body.id}/draft`,
        { categoryId: geo.id, subcategoryId: arab.id, tags: ['smoke'] },
      );
      expect(saved.body).toMatchObject({
        categoryId: geo.id,
        subcategoryId: arab.id,
        tags: ['smoke'],
        problems: [],
      });
      const pub = await as(creator).post(
        `/studio/quizzes/${draft.body.id}/publish`,
      );
      expect(pub.body).toMatchObject({ status: 'REVIEW', publishedVersion: 1 });
      expectCoded(
        await as(creator).post(`/studio/quizzes/${draft.body.id}/ai-draft`, {
          topic: 'أفلام عادل إمام',
        }),
        503,
        'AI_UNAVAILABLE',
      );
    });

    it('parse validates the body', async () => {
      for (const bad of [
        {},
        { text: 'x', kind: 'xml' },
        { text: 'x', nope: 1 },
      ])
        expectCoded(
          await as(creator).post('/studio/imports/parse', bad),
          400,
          'VALIDATION',
        );
    });

    it('document: no items gives an empty CLASSIC document', async () => {
      const res = await as(creator).post('/studio/imports/document', {});
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ format: 'CLASSIC', items: [] });
    });

    it('document: takes parse output with an unmatched CSV answer (correctIndex -1 or null)', async () => {
      const csv = await as(creator).post('/studio/imports/parse', {
        kind: 'csv',
        text: 'question,options,correct\nأكبر كوكب؟,المريخ;المشتري,زحل\nأصغر كوكب؟,عطارد;المريخ,0\n',
      });
      expect(csv.body.items.map((i: Json) => i.correctIndex)).toEqual([
        null,
        -1,
      ]);
      const res = await as(creator).post('/studio/imports/document', {
        items: csv.body.items,
        format: 'MULTIPLE_CHOICE',
      });
      expect(res.status).toBe(201);
      expect(res.body.items).toHaveLength(2);
    });

    it('document validates the body', async () => {
      const item = { prompt: 'p', answer: 'a', aliases: [] };
      for (const bad of [
        { nope: 1 },
        { items: [item], nope: 1 },
        { items: [{ ...item, nope: 1 }] },
        { items: 'x' },
        { items: [item], format: 'BOGUS' },
        { items: [{ ...item, answer: 3 }] },
        { items: [{ prompt: 'p', aliases: [] }] },
        { items: [{ ...item, aliases: 'a' }] },
        { items: [{ ...item, aliases: [1] }] },
        { items: [{ ...item, options: ['x', 2] }] },
        { items: [{ ...item, correctIndex: '1' }] },
        { items: [{ ...item, correctIndex: 1.5 }] },
      ]) {
        // More cases than the 10/s per-user limit allows in one burst.
        await resetThrottles(t);
        expectCoded(
          await as(creator).post('/studio/imports/document', bad),
          400,
          'VALIDATION',
        );
      }
    });

    it('both need a token', async () => {
      expectCoded(
        await as({}).post('/studio/imports/parse', { text: PASTE }),
        401,
        'UNAUTHORIZED',
      );
      expectCoded(
        await as({}).post('/studio/imports/document', { items: [] }),
        401,
        'UNAUTHORIZED',
      );
    });
  });

  describe('POST /studio/imports/photo', () => {
    const body = { imageBase64: PNG_1PX, mime: 'image/png', lang: 'ar-EG' };

    it('answers 503 without the AI', async () => {
      expectCoded(
        await as(creator).post('/studio/imports/photo', body),
        503,
        'AI_UNAVAILABLE',
      );
    });

    it('maps the vision reply into candidates', async () => {
      t.ai.respondWith(() => ({
        items: [
          { prompt: 'مصر', answer: 'القاهرة', aliases: ['كايرو'], hint: 'h' },
          { answer: 'الرياض' },
        ],
      }));
      const res = await as(creator).post('/studio/imports/photo', body);
      expect(res.status).toBe(201);
      expect(res.body.items).toEqual([
        { prompt: 'مصر', answer: 'القاهرة', aliases: ['كايرو'], hint: 'h' },
        { prompt: '', answer: 'الرياض', aliases: [] },
      ]);
      const call = t.ai.calls[t.ai.calls.length - 1];
      expect(call.images).toEqual([
        { base64: PNG_1PX, mediaType: 'image/png' },
      ]);
    });

    it('validates the body and needs a token', async () => {
      for (const bad of [
        { imageBase64: PNG_1PX, mime: 'image/gif' },
        { mime: 'image/png' },
        { ...body, nope: 1 },
      ])
        expectCoded(
          await as(creator).post('/studio/imports/photo', bad),
          400,
          'VALIDATION',
        );
      expectCoded(
        await as({}).post('/studio/imports/photo', body),
        401,
        'UNAUTHORIZED',
      );
    });
  });

  describe('POST /studio/imports/voice', () => {
    const body = {
      audioBase64: Buffer.from('RIFF0000WAVE').toString('base64'),
      mime: 'audio/wav',
      lang: 'ar-EG',
    };

    it('degrades to 503 SPEECH_UNAVAILABLE without Azure speech', async () => {
      expectCoded(
        await as(creator).post('/studio/imports/voice', body),
        503,
        'SPEECH_UNAVAILABLE',
      );
    });

    it('validates the body and needs a token', async () => {
      for (const bad of [
        { ...body, mime: 'audio/mp3' },
        { mime: 'audio/wav' },
        { ...body, nope: 1 },
      ])
        expectCoded(
          await as(creator).post('/studio/imports/voice', bad),
          400,
          'VALIDATION',
        );
      expectCoded(
        await as({}).post('/studio/imports/voice', body),
        401,
        'UNAUTHORIZED',
      );
    });
  });

  describe('voices and TTS', () => {
    it('GET /studio/voices lists the six host voices', async () => {
      const res = await as(creator).get('/studio/voices');
      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(6);
      expect(res.body).toEqual(VOICES);
      for (const v of res.body)
        expect(Object.keys(v).sort()).toEqual([
          'gender',
          'id',
          'label',
          'locale',
        ]);
      expectCoded(await as({}).get('/studio/voices'), 401, 'UNAUTHORIZED');
    });

    it('POST /studio/tts degrades to 503 SPEECH_UNAVAILABLE without Azure speech', async () => {
      expectCoded(
        await as(creator).post('/studio/tts', {
          text: 'مرحبا',
          lang: 'ar-EG',
          voice: 'ar-EG-SalmaNeural',
          style: 'cheerful',
        }),
        503,
        'SPEECH_UNAVAILABLE',
      );
    });

    it('POST /studio/tts validates the body and needs a token', async () => {
      for (const bad of [
        { text: 'x'.repeat(301) },
        { text: 'hi', style: 'angry' },
        { text: 'hi', nope: 1 },
        {},
      ])
        expectCoded(
          await as(creator).post('/studio/tts', bad),
          400,
          'VALIDATION',
        );
      expectCoded(
        await as({}).post('/studio/tts', { text: 'hi' }),
        401,
        'UNAUTHORIZED',
      );
    });
  });
});
