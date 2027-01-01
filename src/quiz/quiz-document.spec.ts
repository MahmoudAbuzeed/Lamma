import { readdirSync, readFileSync } from 'fs';
import { resolve } from 'path';
import type { QuizFormat } from '@prisma/client';
import {
  DEFAULT_MATCH,
  MatchOptions,
  hashKey,
  normalize,
} from '../answer-match/normalize';
import {
  AnswerPayload,
  FORMAT_INPUTS,
  InputKind,
  Item,
  QuizDocument,
  checkAnswer,
  computeAnswerKeys,
  itemDifficulty,
  matchOptionsOf,
  revealFor,
  sanitizeDocument,
  validateDocumentSemantics,
} from './quiz-document';

const CONTRACTS = resolve(__dirname, '../../contracts');
const TOL = { sliderPct: 5, mapKm: 100 };

interface Fixture {
  id: string;
  format: QuizFormat;
  doc: QuizDocument;
}

const fixtures: Fixture[] = readdirSync(resolve(CONTRACTS, 'fixtures'))
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map(
    (f) =>
      JSON.parse(
        readFileSync(resolve(CONTRACTS, 'fixtures', f), 'utf8'),
      ) as Fixture,
  );

const vectors = (
  JSON.parse(readFileSync(resolve(CONTRACTS, 'vectors.json'), 'utf8')) as {
    cases: Array<{
      id: string;
      input: string;
      canonical: string;
      aliases?: string[];
      opts?: Partial<MatchOptions>;
      expect: boolean;
    }>;
  }
).cases;

const ALL_FORMATS = Object.keys(FORMAT_INPUTS) as QuizFormat[];

const SECRET_ITEM_FIELDS = [
  'answer',
  'regionId',
  'orderIndex',
  'bucketId',
  'gridCells',
  'poolOptionId',
  // Often states the answer; delivered with the reveal instead.
  'explanation',
];
const SECRET_INPUT_FIELDS = [
  'correctOptionId',
  'correct',
  'correctValue',
  'correctPoint',
  'correctEmoji',
];

function doc(
  format: QuizFormat,
  items: Item[],
  extra: Partial<QuizDocument> = {},
): QuizDocument {
  const kinds = [...new Set(items.map((i) => i.input.kind))];
  const allowed = kinds.length ? kinds : [FORMAT_INPUTS[format][0]];
  return {
    version: 1,
    format,
    settings: { defaultInput: allowed[0], allowedInputs: allowed },
    items,
    ...extra,
  };
}

function item(kind: InputKind, rest: Partial<Item> = {}): Item {
  return {
    id: rest.id ?? 'x',
    prompt: { kind: 'text', text: 'q' },
    ...rest,
    input: { kind, ...(rest.input ?? {}) },
  };
}

/** The payload a perfect player sends for an item, derived from the full document. */
function correctPayload(d: QuizDocument, q: Item): AnswerPayload {
  const inp = q.input;
  switch (inp.kind) {
    case 'typed':
    case 'handwriting':
    case 'voice':
      return { text: q.answer!.canonical };
    case 'mcq':
      return { optionId: inp.correctOptionId! };
    case 'true_false':
      return { value: inp.correct! };
    case 'tap_region':
      return { regionId: (q.regionId ?? q.poolOptionId)! };
    case 'emoji':
      return { emoji: inp.correctEmoji! };
    case 'drag_bucket':
      return { assignments: { [q.id]: q.bucketId! } };
    case 'drag_order':
      return {
        order: [...d.items]
          .sort((a, b) => a.orderIndex! - b.orderIndex!)
          .map((i) => i.id),
      };
    case 'slider':
      return { value: inp.correctValue! };
    case 'point_map':
      return { lat: inp.correctPoint!.lat, lng: inp.correctPoint!.lng };
    default:
      throw new Error(`no payload for ${inp.kind as string}`);
  }
}

function wrongPayload(d: QuizDocument, q: Item): AnswerPayload {
  const inp = q.input;
  switch (inp.kind) {
    case 'typed':
    case 'handwriting':
    case 'voice':
      return { text: 'zzzz-not-an-answer' };
    case 'mcq':
      return {
        optionId: inp.options!.find((o) => o.id !== inp.correctOptionId)!.id,
      };
    case 'true_false':
      return { value: !inp.correct };
    case 'tap_region':
      return { regionId: 'no-such-region' };
    case 'emoji':
      return { emoji: '🚫' };
    case 'drag_bucket':
      return { assignments: { [q.id]: 'no-such-bucket' } };
    case 'drag_order':
      return {
        order: [...d.items]
          .sort((a, b) => b.orderIndex! - a.orderIndex!)
          .map((i) => i.id),
      };
    case 'slider': {
      const r = inp.range!;
      const far =
        inp.correctValue! - r.min > r.max - inp.correctValue! ? r.min : r.max;
      return { value: far };
    }
    case 'point_map':
      return {
        lat: -inp.correctPoint!.lat,
        lng: inp.correctPoint!.lng + 180,
      };
    default:
      throw new Error(`no payload for ${inp.kind as string}`);
  }
}

describe('golden fixtures', () => {
  it('cover every format', () => {
    expect(new Set(fixtures.map((f) => f.doc.format))).toEqual(
      new Set(ALL_FORMATS),
    );
  });

  describe.each(fixtures.map((f) => [f.id, f] as const))('%s', (_id, fx) => {
    it('passes semantic validation', () => {
      expect(validateDocumentSemantics(fx.doc)).toEqual([]);
    });

    it('scores the revealed answer correct and a wrong one incorrect', () => {
      for (const q of fx.doc.items) {
        const right = checkAnswer(fx.doc, q, correctPayload(fx.doc, q), TOL);
        expect({ id: q.id, ...right }).toMatchObject({
          id: q.id,
          isCorrect: true,
          closeness: 1,
        });
        // drag_order with a reversed order can leave the middle item in place.
        const mid =
          q.input.kind === 'drag_order' &&
          q.orderIndex === (fx.doc.items.length - 1) / 2;
        if (mid) continue;
        const wrong = checkAnswer(fx.doc, q, wrongPayload(fx.doc, q), TOL);
        expect({ id: q.id, ...wrong }).toMatchObject({
          id: q.id,
          isCorrect: false,
          closeness: 0,
        });
      }
    });

    it('sanitizes every secret field and leaves the original intact', () => {
      const before = JSON.stringify(fx.doc);
      const clean = sanitizeDocument(fx.doc);
      expect(JSON.stringify(fx.doc)).toBe(before);
      expect(clean.items).toHaveLength(fx.doc.items.length);
      for (const q of clean.items) {
        for (const f of SECRET_ITEM_FIELDS) expect(q).not.toHaveProperty(f);
        for (const f of SECRET_INPUT_FIELDS)
          expect(q.input).not.toHaveProperty(f);
        if (clean.format === 'PICTURE_BOX')
          expect(q).not.toHaveProperty('mediaId');
      }
      for (const c of clean.grid?.cells ?? [])
        expect(c).not.toHaveProperty('answer');
    });

    it('keeps what the client needs to render', () => {
      const clean = sanitizeDocument(fx.doc);
      fx.doc.items.forEach((q, i) => {
        expect(clean.items[i].id).toBe(q.id);
        expect(clean.items[i].prompt).toEqual(q.prompt);
        expect(clean.items[i].input.kind).toBe(q.input.kind);
        expect(clean.items[i].input.options).toEqual(q.input.options);
        expect(clean.items[i].input.emojiOptions).toEqual(q.input.emojiOptions);
        expect(clean.items[i].input.range).toEqual(q.input.range);
      });
      expect(clean.settings).toEqual(fx.doc.settings);
      expect(clean.pool).toEqual(fx.doc.pool);
      expect(clean.regions).toEqual(fx.doc.regions);
      expect(clean.buckets).toEqual(fx.doc.buckets);
      if (fx.doc.format === 'PICTURE_BOX')
        expect(clean.media).toEqual(expect.arrayContaining(fx.doc.media ?? []));
      else expect(clean.media).toEqual(fx.doc.media);
      expect(clean.media?.length).toBe(fx.doc.media?.length);
      if (fx.doc.grid) {
        expect(clean.grid!.rows).toBe(fx.doc.grid.rows);
        expect(clean.grid!.cols).toBe(fx.doc.grid.cols);
        expect(clean.grid!.cells.map((c) => [c.row, c.col, c.block])).toEqual(
          fx.doc.grid.cells.map((c) => [c.row, c.col, c.block]),
        );
      }
    });

    it('computes answer keys that a client can match by hashing', () => {
      const salt = 'fixed-salt';
      const keys = computeAnswerKeys(fx.doc, salt);
      expect(keys.salt).toBe(salt);
      const opts = matchOptionsOf(fx.doc);
      for (const q of fx.doc.items) {
        const k = q.input.kind;
        if (k === 'slider' || k === 'point_map') {
          expect(keys.items[q.id]).toBeUndefined();
          continue;
        }
        expect(keys.items[q.id]?.length).toBeGreaterThan(0);
        if (k === 'typed' || k === 'handwriting' || k === 'voice') {
          expect(keys.items[q.id]).toContain(
            hashKey(normalize(q.answer!.canonical, opts), salt),
          );
        }
      }
    });
  });
});

describe('answer-match vectors through checkAnswer', () => {
  it.each(vectors.map((v) => [v.id, v] as const))('%s', (_id, v) => {
    const q = item('typed', {
      answer: { canonical: v.canonical, aliases: v.aliases },
    });
    const d = doc('CLASSIC', [q]);
    d.settings.typedMatching = v.opts;
    const res = checkAnswer(d, q, { text: v.input }, TOL);
    expect(res.isCorrect).toBe(v.expect);
    expect(res.closeness).toBe(v.expect ? 1 : 0);
    // Without fuzzy matching, the hashed key set agrees with the server check.
    if (!v.opts?.fuzzy) {
      const keys = computeAnswerKeys(d, 's').items[q.id] ?? [];
      const needle = normalize(v.input, matchOptionsOf(d));
      expect(keys.includes(hashKey(needle, 's'))).toBe(v.expect);
    }
  });
});

describe('checkAnswer', () => {
  const check = (q: Item, payload: unknown, d?: QuizDocument) =>
    checkAnswer(d ?? doc('CLASSIC', [q]), q, payload as AnswerPayload, TOL);

  describe.each(['typed', 'handwriting', 'voice'] as const)('%s', (kind) => {
    const q = item(kind, {
      answer: { canonical: 'القاهرة', aliases: ['كايرو'] },
    });
    it('matches canonical, alias and normalized forms', () => {
      expect(check(q, { text: 'القاهرة' })).toEqual({
        isCorrect: true,
        closeness: 1,
        matchedKey: normalize('القاهرة'),
      });
      expect(check(q, { text: 'كايرو' }).isCorrect).toBe(true);
      expect(check(q, { text: '  قاهره ' }).isCorrect).toBe(true);
    });
    it('rejects a wrong, empty or non-string answer', () => {
      expect(check(q, { text: 'الرياض' })).toEqual({
        isCorrect: false,
        closeness: 0,
        matchedKey: undefined,
      });
      expect(check(q, { text: '' }).isCorrect).toBe(false);
      expect(check(q, { text: 42 })).toEqual({
        isCorrect: false,
        closeness: 0,
      });
      expect(check(q, {})).toEqual({ isCorrect: false, closeness: 0 });
    });
    it('rejects everything when the item has no answer', () => {
      expect(check(item(kind), { text: '' })).toEqual({
        isCorrect: false,
        closeness: 0,
      });
    });
  });

  it('typed honours the document typedMatching options', () => {
    const q = item('typed', { answer: { canonical: 'Alexandria' } });
    const strict = doc('CLASSIC', [q]);
    const fuzzy = doc('CLASSIC', [q]);
    fuzzy.settings.typedMatching = { fuzzy: true };
    expect(check(q, { text: 'Alexandira' }, strict).isCorrect).toBe(false);
    expect(check(q, { text: 'Alexandira' }, fuzzy).isCorrect).toBe(true);
  });

  describe('mcq', () => {
    const q = item('mcq', {
      input: {
        kind: 'mcq',
        options: [{ id: 'a' }, { id: 'b' }],
        correctOptionId: 'b',
      },
    });
    it('scores the correct option only', () => {
      expect(check(q, { optionId: 'b' })).toEqual({
        isCorrect: true,
        closeness: 1,
      });
      expect(check(q, { optionId: 'a' })).toEqual({
        isCorrect: false,
        closeness: 0,
      });
      expect(check(q, {})).toEqual({ isCorrect: false, closeness: 0 });
    });
    it('never scores an item without correctOptionId', () => {
      const broken = item('mcq', {
        input: { kind: 'mcq', options: [{ id: 'a' }, { id: 'b' }] },
      });
      expect(check(broken, {})).toEqual({ isCorrect: false, closeness: 0 });
      expect(check(broken, { optionId: undefined })).toEqual({
        isCorrect: false,
        closeness: 0,
      });
      expect(check(broken, { text: 'a' })).toEqual({
        isCorrect: false,
        closeness: 0,
      });
    });
  });

  describe('true_false', () => {
    it.each([true, false])('scores value === correct (%s)', (correct) => {
      const q = item('true_false', { input: { kind: 'true_false', correct } });
      expect(check(q, { value: correct })).toEqual({
        isCorrect: true,
        closeness: 1,
      });
      expect(check(q, { value: !correct })).toEqual({
        isCorrect: false,
        closeness: 0,
      });
    });
    it('does not coerce truthy values', () => {
      const q = item('true_false', {
        input: { kind: 'true_false', correct: true },
      });
      expect(check(q, { value: 1 }).isCorrect).toBe(false);
      expect(check(q, { value: 'true' }).isCorrect).toBe(false);
    });
    it('never scores an item without correct', () => {
      const broken = item('true_false');
      expect(check(broken, {})).toEqual({ isCorrect: false, closeness: 0 });
      expect(check(broken, { value: undefined }).isCorrect).toBe(false);
    });
  });

  describe('tap_region', () => {
    it('matches regionId, falling back to poolOptionId', () => {
      const r = item('tap_region', { regionId: 'EG' });
      expect(check(r, { regionId: 'EG' }).isCorrect).toBe(true);
      expect(check(r, { regionId: 'SA' }).isCorrect).toBe(false);
      const p = item('tap_region', { poolOptionId: 'p0' });
      expect(check(p, { regionId: 'p0' }).isCorrect).toBe(true);
      expect(check(p, { regionId: 'p1' }).isCorrect).toBe(false);
    });
    it('rejects a missing payload even when the item has no target', () => {
      expect(check(item('tap_region'), {}).isCorrect).toBe(false);
      expect(check(item('tap_region', { regionId: 'EG' }), {}).isCorrect).toBe(
        false,
      );
    });
  });

  describe('emoji', () => {
    const q = item('emoji', {
      input: { kind: 'emoji', emojiOptions: ['🇰🇼', '🇶🇦'], correctEmoji: '🇰🇼' },
    });
    it('matches the exact emoji', () => {
      expect(check(q, { emoji: '🇰🇼' })).toEqual({
        isCorrect: true,
        closeness: 1,
      });
      expect(check(q, { emoji: '🇶🇦' }).isCorrect).toBe(false);
      expect(check(q, {}).isCorrect).toBe(false);
      expect(check(item('emoji'), {}).isCorrect).toBe(false);
    });
  });

  describe('drag_bucket', () => {
    const q = item('drag_bucket', { id: 's1', bucketId: 'b0' });
    it('reads the assignment for this item', () => {
      expect(check(q, { assignments: { s1: 'b0', s2: 'b1' } })).toEqual({
        isCorrect: true,
        closeness: 1,
      });
      expect(check(q, { assignments: { s1: 'b1' } }).isCorrect).toBe(false);
      expect(check(q, { assignments: { s2: 'b0' } }).isCorrect).toBe(false);
      expect(check(q, {}).isCorrect).toBe(false);
    });
    it('never scores an item without bucketId', () => {
      const broken = item('drag_bucket', { id: 's1' });
      expect(check(broken, {}).isCorrect).toBe(false);
      expect(check(broken, { assignments: {} }).isCorrect).toBe(false);
    });
  });

  describe('drag_order', () => {
    const items = ['o0', 'o1', 'o2'].map((id, i) =>
      item('drag_order', { id, orderIndex: i }),
    );
    const d = doc('ORDER_UP', items);
    it('scores each item by its own position', () => {
      const r = (order: unknown) =>
        items.map((q) => check(q, { order }, d).isCorrect);
      expect(r(['o0', 'o1', 'o2'])).toEqual([true, true, true]);
      expect(r(['o1', 'o0', 'o2'])).toEqual([false, false, true]);
      expect(r([])).toEqual([false, false, false]);
      expect(r(undefined)).toEqual([false, false, false]);
    });
    it('rejects an item without orderIndex and a non-array order', () => {
      expect(
        check(item('drag_order', { id: 'o0' }), { order: ['o0'] }, d),
      ).toMatchObject({ isCorrect: false });
      const single = item('drag_order', { id: 'a', orderIndex: 0 });
      expect(check(single, { order: 'abc' }, d).isCorrect).toBe(false);
    });
  });

  describe('slider', () => {
    const slider = (input: Partial<Item['input']>) =>
      item('slider', { input: { kind: 'slider', ...input } });

    it('uses an absolute tolerance with linear decay to 3x', () => {
      const q = slider({
        range: { min: 1980, max: 2020 },
        correctValue: 2000,
        tolerance: { abs: 2 },
      });
      expect(check(q, { value: 2000 })).toEqual({
        isCorrect: true,
        closeness: 1,
      });
      expect(check(q, { value: 2002 }).closeness).toBe(1);
      expect(check(q, { value: 2004 }).closeness).toBeCloseTo(0.5);
      expect(check(q, { value: 2006 })).toEqual({
        isCorrect: false,
        closeness: 0,
      });
    });
    it('uses the item pct of the range, then the mode pct', () => {
      const own = slider({
        range: { min: 0, max: 100 },
        correctValue: 50,
        tolerance: { pct: 10 },
      });
      expect(check(own, { value: 60 }).closeness).toBe(1);
      expect(check(own, { value: 70 }).closeness).toBeCloseTo(0.5);
      const mode = slider({ range: { min: 0, max: 100 }, correctValue: 50 });
      expect(check(mode, { value: 55 }).closeness).toBe(1);
      expect(check(mode, { value: 65 }).closeness).toBe(0);
    });
    it('falls back to |correctValue| (or 1) when there is no range', () => {
      const big = slider({ correctValue: 200 });
      expect(check(big, { value: 210 }).closeness).toBe(1);
      const zero = slider({ correctValue: 0 });
      expect(check(zero, { value: 0.05 }).closeness).toBe(1);
      expect(check(zero, { value: 0.2 }).closeness).toBe(0);
    });
    it('rejects non-numeric payloads and items without correctValue', () => {
      const q = slider({ range: { min: 0, max: 10 }, correctValue: 5 });
      expect(check(q, { value: '5' })).toEqual({
        isCorrect: false,
        closeness: 0,
      });
      expect(check(q, {})).toEqual({ isCorrect: false, closeness: 0 });
      expect(check(slider({}), { value: 5 })).toEqual({
        isCorrect: false,
        closeness: 0,
      });
    });
  });

  describe('point_map', () => {
    const cairo = { lat: 30.0444, lng: 31.2357 };
    const alex = { lat: 31.2001, lng: 29.9187 }; // ~180 km from Cairo
    it('scores by great-circle distance against the mode tolerance', () => {
      const q = item('point_map', {
        input: { kind: 'point_map', correctPoint: cairo },
      });
      expect(check(q, cairo)).toEqual({ isCorrect: true, closeness: 1 });
      const near = check(q, alex);
      expect(near.isCorrect).toBe(true);
      expect(near.closeness).toBeGreaterThan(0.5);
      expect(near.closeness).toBeLessThan(0.7);
      expect(check(q, { lat: 51.5, lng: -0.12 })).toEqual({
        isCorrect: false,
        closeness: 0,
      });
    });
    it('prefers the item km tolerance', () => {
      const q = item('point_map', {
        input: {
          kind: 'point_map',
          correctPoint: cairo,
          tolerance: { km: 200 },
        },
      });
      expect(check(q, alex).closeness).toBe(1);
    });
    it('rejects missing coordinates and items without correctPoint', () => {
      const q = item('point_map', {
        input: { kind: 'point_map', correctPoint: cairo },
      });
      expect(check(q, { lat: 30 }).isCorrect).toBe(false);
      expect(check(q, { lat: '30', lng: 31 }).isCorrect).toBe(false);
      expect(check(item('point_map'), cairo).isCorrect).toBe(false);
    });
  });

  it('rejects an unknown input kind', () => {
    const q = item('hologram' as InputKind);
    expect(check(q, { text: 'x' })).toEqual({
      isCorrect: false,
      closeness: 0,
    });
  });
});

describe('validateDocumentSemantics', () => {
  const v = validateDocumentSemantics;
  const typed = (rest: Partial<Item> = {}) =>
    item('typed', { answer: { canonical: 'a' }, ...rest });

  it('rejects inputs the format does not allow', () => {
    const d = doc('CLASSIC', [typed()]);
    d.settings.allowedInputs = ['typed', 'drag_order'];
    expect(v(d)).toContain('input "drag_order" is not allowed for CLASSIC');
  });

  it('requires defaultInput to be among allowedInputs', () => {
    const d = doc('CLASSIC', [typed()]);
    d.settings.defaultInput = 'voice';
    expect(v(d)).toContain(
      'settings.defaultInput must be in settings.allowedInputs',
    );
  });

  it('flags duplicate ids, unlisted inputs and dangling media', () => {
    const d = doc('CLASSIC', [
      typed({ id: 'a' }),
      typed({
        id: 'a',
        prompt: { kind: 'image', mediaId: 'm9' },
        mediaId: 'm8',
      }),
    ]);
    d.items.push(item('voice', { id: 'b', answer: { canonical: 'x' } }));
    expect(v(d)).toEqual([
      'items[1] (a): duplicate item id',
      'items[1] (a): prompt.mediaId "m9" not in media',
      'items[1] (a): mediaId "m8" not in media',
      'items[2] (b): input "voice" not in allowedInputs',
    ]);
  });

  it.each(['typed', 'handwriting', 'voice'] as const)(
    '%s items need an answer',
    (kind) => {
      expect(v(doc('CLASSIC', [item(kind)]))).toEqual([
        'items[0] (x): typed/handwriting/voice items need an answer',
      ]);
    },
  );

  it('mcq needs correctOptionId among the options and known option media', () => {
    const bad = item('mcq', {
      input: {
        kind: 'mcq',
        options: [{ id: 'a', mediaId: 'nope' }, { id: 'b' }],
        correctOptionId: 'c',
      },
    });
    expect(v(doc('MULTIPLE_CHOICE', [bad]))).toEqual([
      'items[0] (x): correctOptionId must be one of the options',
      'items[0] (x): option media "nope" not in media',
    ]);
    const missing = item('mcq', {
      input: { kind: 'mcq', options: [{ id: 'a' }, { id: 'b' }] },
    });
    expect(v(doc('MULTIPLE_CHOICE', [missing]))).toEqual([
      'items[0] (x): correctOptionId must be one of the options',
    ]);
  });

  it('slider correctValue must sit inside the range', () => {
    const s = (correctValue: number) =>
      item('slider', {
        input: { kind: 'slider', range: { min: 0, max: 10 }, correctValue },
      });
    expect(v(doc('CLASSIC', [s(10)]))).toEqual([]);
    expect(v(doc('CLASSIC', [s(11)]))).toEqual([
      'items[0] (x): correctValue outside range',
    ]);
    expect(v(doc('CLASSIC', [s(-1)]))).toHaveLength(1);
  });

  it('emoji correctEmoji must be one of emojiOptions', () => {
    const e = item('emoji', {
      input: { kind: 'emoji', emojiOptions: ['a', 'b'], correctEmoji: 'c' },
    });
    expect(v(doc('CLASSIC', [e]))).toEqual([
      'items[0] (x): correctEmoji must be one of emojiOptions',
    ]);
  });

  describe('per format', () => {
    it('CLICKABLE items must reference the pool', () => {
      const pool = [{ id: 'p0' }];
      expect(
        v(
          doc('CLICKABLE', [item('tap_region', { poolOptionId: 'p0' })], {
            pool,
          }),
        ),
      ).toEqual([]);
      expect(
        v(
          doc('CLICKABLE', [item('tap_region', { poolOptionId: 'p9' })], {
            pool,
          }),
        ),
      ).toEqual(['items[0] (x): poolOptionId must reference the pool']);
      expect(v(doc('CLICKABLE', [item('tap_region')], { pool }))).toHaveLength(
        1,
      );
    });

    it('PICTURE_CLICK regions need a shape and items a known regionId', () => {
      const regions = [
        { id: 'r0', shape: { type: 'rect' as const, x: 0, y: 0, w: 1, h: 1 } },
        { id: 'r1' },
      ];
      expect(
        v(
          doc(
            'PICTURE_CLICK',
            [
              item('tap_region', { id: 'a', regionId: 'r0' }),
              item('tap_region', { id: 'b', regionId: 'zz' }),
            ],
            { regions },
          ),
        ),
      ).toEqual([
        'items[1] (b): regionId must reference regions',
        'region r1: shape required for PICTURE_CLICK',
      ]);
    });

    it('MAP regions need svgId; tap items a regionId; point items a correctPoint', () => {
      const regions = [{ id: 'EG', svgId: 'EG' }, { id: 'SA' }];
      expect(
        v(
          doc(
            'MAP',
            [
              item('tap_region', { id: 'a', regionId: 'EG' }),
              item('tap_region', { id: 'b' }),
              item('point_map', { id: 'c' }),
              item('point_map', {
                id: 'd',
                input: { kind: 'point_map', correctPoint: { lat: 1, lng: 2 } },
              }),
            ],
            { regions },
          ),
        ),
      ).toEqual([
        'items[1] (b): regionId must reference regions',
        'items[2] (c): point_map needs correctPoint',
        'region SA: svgId required for MAP',
      ]);
    });

    describe('ORDER_UP', () => {
      const order = (...idx: Array<number | undefined>) =>
        doc(
          'ORDER_UP',
          idx.map((orderIndex, i) =>
            item('drag_order', { id: `o${i}`, orderIndex }),
          ),
        );
      it('accepts a 0-based permutation in any item order', () => {
        expect(v(order(0, 1, 2))).toEqual([]);
        expect(v(order(2, 0, 1))).toEqual([]);
      });
      it('requires orderIndex and rejects duplicates', () => {
        expect(v(order(0, undefined))).toEqual([
          'items[1] (o1): orderIndex required',
        ]);
        expect(v(order(0, 1, 1))).toEqual([
          'items[2] (o2): duplicate orderIndex',
        ]);
      });
      it.each([
        ['a gap', [0, 1, 3]],
        ['1-based indices', [1, 2, 3]],
        ['a negative index', [-1, 0, 1]],
        ['a fractional index', [0, 0.5, 1]],
      ])('rejects %s', (_label, idx) => {
        expect(v(order(...idx))).toContain(
          'orderIndex values must be 0..2 with no gaps',
        );
      });
    });

    it('SORTABLE items must reference buckets', () => {
      const buckets = [{ id: 'b0' }];
      expect(
        v(
          doc('SORTABLE', [item('drag_bucket', { bucketId: 'b0' })], {
            buckets,
          }),
        ),
      ).toEqual([]);
      expect(
        v(
          doc('SORTABLE', [item('drag_bucket', { bucketId: 'b1' })], {
            buckets,
          }),
        ),
      ).toEqual(['items[0] (x): bucketId must reference buckets']);
    });

    it('GRID items need gridCells and cells must sit inside the grid', () => {
      const grid = {
        rows: 2,
        cols: 2,
        cells: [
          { row: 0, col: 0, answer: 'A' },
          { row: 2, col: 0, answer: 'B' },
          { row: 0, col: 2, answer: 'C' },
        ],
      };
      expect(
        v(
          doc(
            'GRID',
            [
              typed({ id: 'a', gridCells: [[0, 0]] }),
              typed({ id: 'b', gridCells: [] }),
            ],
            { grid },
          ),
        ),
      ).toEqual([
        'items[1] (b): gridCells required',
        'grid cell (2,0) outside the grid',
        'grid cell (0,2) outside the grid',
      ]);
    });

    it.each(['SLIDESHOW', 'PICTURE_BOX'] as const)(
      '%s items need a picture on the item or the prompt',
      (format) => {
        const media = [{ id: 'm', assetId: 'a', kind: 'image' as const }];
        expect(
          v(
            doc(
              format,
              [
                typed({ id: 'a', mediaId: 'm' }),
                typed({ id: 'b', prompt: { kind: 'image', mediaId: 'm' } }),
                typed({ id: 'c' }),
              ],
              { media },
            ),
          ),
        ).toEqual(['items[2] (c): a picture is required']);
      },
    );

    it.each(['CLASSIC', 'MULTIPLE_CHOICE'] as const)(
      '%s has no per-item structure rule',
      (format) => {
        const mcq = item('mcq', {
          input: {
            kind: 'mcq',
            options: [{ id: 'a' }, { id: 'b' }],
            correctOptionId: 'a',
          },
        });
        expect(v(doc(format, [mcq]))).toEqual([]);
      },
    );
  });
});

describe('sanitizeDocument', () => {
  it('strips every secret field from a document that sets all of them', () => {
    const full: Item = {
      id: 'x',
      prompt: { kind: 'text', text: 'q' },
      input: {
        kind: 'mcq',
        options: [{ id: 'a' }],
        correctOptionId: 'a',
        correct: true,
        correctValue: 1,
        correctPoint: { lat: 1, lng: 1 },
        correctEmoji: 'e',
        range: { min: 0, max: 1 },
        emojiOptions: ['e'],
        tolerance: { abs: 1 },
      },
      answer: { canonical: 'a' },
      regionId: 'r',
      orderIndex: 0,
      bucketId: 'b',
      gridCells: [[0, 0]],
      poolOptionId: 'p',
      mediaId: 'm',
      hint: 'h',
      explanation: 'because a',
    };
    for (const format of ALL_FORMATS) {
      const d = doc(format, [full], {
        grid: { rows: 1, cols: 1, cells: [{ row: 0, col: 0, answer: 'A' }] },
      });
      const clean = sanitizeDocument(d);
      const q = clean.items[0];
      for (const f of SECRET_ITEM_FIELDS) expect(q).not.toHaveProperty(f);
      for (const f of SECRET_INPUT_FIELDS)
        expect(q.input).not.toHaveProperty(f);
      expect(clean.grid!.cells[0]).toEqual({ row: 0, col: 0 });
      expect(q.hint).toBe('h');
      expect(q.input.tolerance).toEqual({ abs: 1 });
      if (format === 'PICTURE_BOX') expect(q).not.toHaveProperty('mediaId');
      else expect(q.mediaId).toBe('m');
      expect(d.items[0].answer).toEqual({ canonical: 'a' });
    }
  });
});

describe('sanitizeDocument: PICTURE_BOX media', () => {
  const pictureBox = (order: number[]) => {
    const items = Array.from({ length: 12 }, (_, i): Item => ({
      id: `b${i}`,
      prompt: { kind: 'text', text: `who ${i}` },
      input: { kind: 'typed' },
      answer: { canonical: `name ${i}` },
      mediaId: `img${i}`,
    }));
    return doc('PICTURE_BOX', items, {
      media: order.map((i) => ({
        id: `img${i}`,
        assetId: `asset-${i}`,
        kind: 'image' as const,
      })),
    });
  };
  const inOrder = [...Array(12).keys()];

  it('lists the pictures in an order that does not follow the items', () => {
    const clean = sanitizeDocument(pictureBox(inOrder));
    const ids = clean.media!.map((m) => m.id);
    expect([...ids].sort()).toEqual(inOrder.map((i) => `img${i}`).sort());
    expect(ids).not.toEqual(inOrder.map((i) => `img${i}`));
    // The order depends on the set of pictures only, so the author's order
    // cannot shine through and repeated reads agree.
    const reversed = sanitizeDocument(pictureBox([...inOrder].reverse()));
    expect(reversed.media!.map((m) => m.id)).toEqual(ids);
  });

  it('leaves media order alone for other formats', () => {
    const d = { ...pictureBox(inOrder), format: 'SLIDESHOW' as const };
    expect(sanitizeDocument(d).media).toEqual(d.media);
  });
});

describe('computeAnswerKeys', () => {
  it('hashes one salted key per discrete item and skips distance inputs', () => {
    const d = doc('CLASSIC', [
      item('typed', {
        id: 't',
        answer: { canonical: 'Cairo', aliases: ['cairo', 'Masr'] },
      }),
      item('mcq', { id: 'm', input: { kind: 'mcq', correctOptionId: 'b' } }),
      item('true_false', {
        id: 'tf1',
        input: { kind: 'true_false', correct: true },
      }),
      item('true_false', {
        id: 'tf0',
        input: { kind: 'true_false', correct: false },
      }),
      item('tap_region', { id: 'r', regionId: 'EG' }),
      item('tap_region', { id: 'p', poolOptionId: 'p0' }),
      item('emoji', { id: 'e', input: { kind: 'emoji', correctEmoji: '🇪🇬' } }),
      item('drag_bucket', { id: 'b', bucketId: 'b0' }),
      item('drag_order', { id: 'o', orderIndex: 2 }),
      item('slider', { id: 's', input: { kind: 'slider', correctValue: 1 } }),
      item('point_map', {
        id: 'pm',
        input: { kind: 'point_map', correctPoint: { lat: 0, lng: 0 } },
      }),
      item('mcq', { id: 'm-none' }),
      item('typed', { id: 't-none' }),
      item('tap_region', { id: 'r-none' }),
      item('emoji', { id: 'e-none' }),
      item('drag_bucket', { id: 'b-none' }),
      item('drag_order', { id: 'o-none' }),
    ]);
    const salt = 'pepper';
    const h = (k: string) => hashKey(k, salt);
    const keys = computeAnswerKeys(d, salt);
    expect(keys).toEqual({
      salt,
      items: {
        t: [h('cairo'), h('masr')],
        m: [h('opt:b')],
        tf1: [h('tf:1')],
        tf0: [h('tf:0')],
        r: [h('region:EG')],
        p: [h('pool:p0')],
        e: [h(`emoji:${normalize('🇪🇬', DEFAULT_MATCH) || '🇪🇬'}`)],
        b: [h('bucket:b0')],
        o: [h('order:2')],
      },
    });
  });

  it('generates a fresh random salt by default', () => {
    const d = doc('CLASSIC', [item('typed', { answer: { canonical: 'a' } })]);
    const a = computeAnswerKeys(d);
    const b = computeAnswerKeys(d);
    expect(a.salt).toMatch(/^[0-9a-f]{24}$/);
    expect(a.salt).not.toBe(b.salt);
    expect(a.items.x).not.toEqual(b.items.x);
  });
});

describe('revealFor', () => {
  it.each<[string, Item, unknown]>([
    [
      'typed display',
      item('typed', { answer: { canonical: 'a', display: 'A!' } }),
      { text: 'A!' },
    ],
    [
      'voice canonical',
      item('voice', { answer: { canonical: 'a' } }),
      { text: 'a' },
    ],
    ['handwriting none', item('handwriting'), { text: undefined }],
    [
      'mcq',
      item('mcq', { input: { kind: 'mcq', correctOptionId: 'b' } }),
      { optionId: 'b' },
    ],
    [
      'true_false',
      item('true_false', { input: { kind: 'true_false', correct: false } }),
      { value: false },
    ],
    [
      'tap_region region',
      item('tap_region', { regionId: 'EG', poolOptionId: 'p' }),
      { regionId: 'EG' },
    ],
    [
      'tap_region pool',
      item('tap_region', { poolOptionId: 'p' }),
      { regionId: 'p' },
    ],
    [
      'emoji',
      item('emoji', { input: { kind: 'emoji', correctEmoji: '🙂' } }),
      { emoji: '🙂' },
    ],
    [
      'drag_bucket',
      item('drag_bucket', { bucketId: 'b1' }),
      { bucketId: 'b1' },
    ],
    ['drag_order', item('drag_order', { orderIndex: 3 }), { orderIndex: 3 }],
    [
      'slider',
      item('slider', { input: { kind: 'slider', correctValue: 7 } }),
      { value: 7 },
    ],
    [
      'point_map',
      item('point_map', {
        input: { kind: 'point_map', correctPoint: { lat: 1, lng: 2 } },
      }),
      { point: { lat: 1, lng: 2 } },
    ],
    ['unknown', item('hologram' as InputKind), {}],
    [
      'picture of the item',
      item('typed', { answer: { canonical: 'a' }, mediaId: 'img1' }),
      { text: 'a', mediaId: 'img1' },
    ],
  ])('%s', (_label, q, expected) => {
    expect(revealFor(q)).toEqual(expected);
  });
});

describe('a pin scored by how near it is', () => {
  const place = (km?: number) =>
    item('point_map', {
      input: {
        kind: 'point_map',
        correctPoint: { lat: 30, lng: 31 },
        ...(km ? { tolerance: { km } } : {}),
      },
    });
  const pin = (lat: number, lng: number, q = place(), d = doc('MAP', [q])) =>
    checkAnswer(
      d,
      q,
      { lat, lng },
      { sliderPct: 5, mapKm: 1, mapReachKm: 3000 },
    );

  it('takes the reach of the mode', () => {
    expect(pin(30, 31)).toMatchObject({ isCorrect: true, closeness: 1 });
    const near = pin(33, 35);
    const far = pin(45, 20);
    expect(near.isCorrect && far.isCorrect).toBe(true);
    expect(near.closeness).toBeGreaterThan(far.closeness);
    expect(pin(-33, 151)).toMatchObject({ isCorrect: false, closeness: 0 });
  });

  it('asks for less when the question is about one country, never for more', () => {
    const luxor: [number, number] = [25.7, 32.6];
    expect(pin(...luxor).isCorrect).toBe(true);
    expect(pin(...luxor, place(400))).toMatchObject({
      isCorrect: false,
      closeness: 0,
    });
    expect(pin(31.2, 29.9, place(400)).isCorrect).toBe(true);
    expect(pin(31.2, 29.9, place(400)).closeness).toBeLessThan(
      pin(31.2, 29.9).closeness,
    );
    expect(pin(45, 20, place(20_000))).toEqual(pin(45, 20));
  });
});

describe('helpers', () => {
  it('matchOptionsOf overlays typedMatching on the defaults', () => {
    const d = doc('CLASSIC', []);
    expect(matchOptionsOf(d)).toEqual(DEFAULT_MATCH);
    d.settings.typedMatching = { fuzzy: true, stripArticle: false };
    expect(matchOptionsOf(d)).toEqual({
      ...DEFAULT_MATCH,
      fuzzy: true,
      stripArticle: false,
    });
  });

  it('itemDifficulty falls back to the quiz difficulty', () => {
    expect(itemDifficulty(item('typed'), 'HARD')).toBe('HARD');
    expect(itemDifficulty(item('typed', { difficulty: 'EASY' }), 'HARD')).toBe(
      'EASY',
    );
  });

  it('every format has a non-empty input list whose default is first', () => {
    for (const f of ALL_FORMATS) {
      expect(FORMAT_INPUTS[f].length).toBeGreaterThan(0);
    }
    expect(ALL_FORMATS).toHaveLength(10);
  });
});
