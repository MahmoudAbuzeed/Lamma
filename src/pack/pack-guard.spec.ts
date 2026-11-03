import type { Item, QuizDocument } from '../quiz/quiz-document';
import {
  applyVerdict,
  structuralProblems,
  validateThemePick,
} from './pack-guard';

const mcq = (n: number, over: Partial<Item> = {}): Item => ({
  id: `i${n}`,
  prompt: { kind: 'text', text: `سؤال رقم ${n}؟` },
  input: {
    kind: 'mcq',
    options: [1, 2, 3, 4].map((o) => ({ id: `i${n}o${o}`, text: `خيار ${o}` })),
    correctOptionId: `i${n}o2`,
  },
  explanation: `شرح ${n}`,
  ...over,
});

const doc = (items: Item[]): QuizDocument => ({
  version: 1,
  format: 'MULTIPLE_CHOICE',
  settings: { defaultInput: 'mcq', allowedInputs: ['mcq'] },
  items,
});

const good = () => doc([1, 2, 3, 4, 5, 6, 7, 8].map((n) => mcq(n)));

describe('structuralProblems', () => {
  it('accepts a clean generated quiz', () => {
    expect(structuralProblems(good())).toEqual([]);
  });

  it('rejects too few items, media and non-text prompts', () => {
    expect(structuralProblems(doc([mcq(1), mcq(2)]))).toContain(
      'too few items (2)',
    );
    const withMedia = {
      ...good(),
      media: { m1: { kind: 'image' } },
    } as unknown as QuizDocument;
    expect(structuralProblems(withMedia)).toContain('media is not allowed');
    const img = good();
    img.items[0].prompt = { kind: 'image', mediaId: 'm1' };
    expect(structuralProblems(img)).toContain('i1: prompt must be text');
  });

  it('requires an explanation, four distinct options and no links', () => {
    const d = good();
    d.items[0].explanation = '';
    d.items[1].input.options = d.items[1].input.options!.slice(0, 3);
    d.items[2].input.options![1].text = d.items[2].input.options![0].text;
    d.items[3].explanation = 'see https://example.com';
    const p = structuralProblems(d);
    expect(p).toContain('i1: explanation is required');
    expect(p).toContain('i2: mcq needs exactly 4 options');
    expect(p).toContain('i3: options repeat');
    expect(p).toContain('i4: links are not allowed');
  });

  it('flags duplicate prompts and typed answers without aliases', () => {
    const d = good();
    d.items[1].prompt.text = d.items[0].prompt.text;
    d.items[2] = mcq(3, {
      input: { kind: 'typed' },
      answer: { canonical: 'القاهرة', aliases: [] },
    });
    const p = structuralProblems(d);
    expect(p).toContain('i2: duplicate prompt');
    expect(p).toContain('i3: typed answer needs at least one alias');
  });
});

describe('applyVerdict', () => {
  it('passes a clean verdict unchanged', () => {
    const r = applyVerdict(good(), { verdict: 'pass', issues: [] });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.doc.items).toHaveLength(8);
  });

  it('rejects factual, offensive and policy issues even under a pass verdict', () => {
    for (const kind of ['factual', 'offensive', 'policy']) {
      const r = applyVerdict(good(), {
        verdict: 'pass',
        issues: [{ itemId: 'i1', kind, note: 'wrong' }],
      });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason.startsWith(kind)).toBe(true);
    }
  });

  it('drops ambiguous items while enough remain, otherwise rejects', () => {
    const r = applyVerdict(good(), {
      verdict: 'flag',
      issues: [
        { itemId: 'i1', kind: 'ambiguous' },
        { itemId: 'i2', kind: 'duplicate_option' },
        { itemId: 'i3', kind: 'grammar' },
      ],
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.doc.items.map((i) => i.id)).toEqual([
        'i3',
        'i4',
        'i5',
        'i6',
        'i7',
        'i8',
      ]);
      expect(r.dropped.sort()).toEqual(['i1', 'i2']);
    }
    const tooMany = applyVerdict(good(), {
      verdict: 'flag',
      issues: ['i1', 'i2', 'i3'].map((itemId) => ({
        itemId,
        kind: 'ambiguous',
      })),
    });
    expect(tooMany.ok).toBe(false);
  });

  it('rejects a flag without details and tolerates malformed issues', () => {
    expect(applyVerdict(good(), { verdict: 'flag' }).ok).toBe(false);
    expect(
      applyVerdict(good(), { verdict: 'pass', issues: 'nope' as never }).ok,
    ).toBe(true);
  });
});

describe('validateThemePick', () => {
  const ids = ['a', 'b'];
  it('accepts a pick among the candidates with sane text', () => {
    expect(
      validateThemePick(
        { candidateId: 'b', title: ' ليلة الدوري ', description: 'وصف' },
        ids,
      ),
    ).toEqual({ candidateId: 'b', title: 'ليلة الدوري', description: 'وصف' });
  });

  it('rejects unknown ids, long or linked text and junk', () => {
    expect(validateThemePick({ candidateId: 'z', title: 'x' }, ids)).toBeNull();
    expect(
      validateThemePick({ candidateId: 'a', title: 'x'.repeat(61) }, ids),
    ).toBeNull();
    expect(
      validateThemePick({ candidateId: 'a', title: 'see www.x.com' }, ids),
    ).toBeNull();
    expect(validateThemePick(null, ids)).toBeNull();
    expect(validateThemePick('a', ids)).toBeNull();
    expect(
      validateThemePick({ candidateId: 'a', title: 'ok', description: 5 }, ids),
    ).toEqual({ candidateId: 'a', title: 'ok', description: null });
  });
});
