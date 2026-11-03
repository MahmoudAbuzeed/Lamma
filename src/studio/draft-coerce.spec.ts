import type { QuizFormat } from '@prisma/client';
import {
  FORMAT_INPUTS,
  Item,
  QuizDocument,
  validateDocumentSemantics,
} from '../quiz/quiz-document';
import { coerceDraft, contentHash } from './draft-coerce';

const typed = (id: string, text: string, canonical: string): Item => ({
  id,
  prompt: { kind: 'text', text },
  input: { kind: 'typed' },
  answer: { canonical },
});

const docOf = (
  items: Item[],
  format: QuizFormat = 'CLASSIC',
  settings: Partial<QuizDocument['settings']> = {},
): QuizDocument => ({
  version: 1,
  format,
  settings: { defaultInput: 'typed', allowedInputs: ['typed'], ...settings },
  items,
});

describe('contentHash', () => {
  const a = typed('a', 'مصر', 'القاهرة');
  const b = typed('b', 'السعودية', 'الرياض');

  it('is a sha256 hex digest', () => {
    expect(contentHash(docOf([a]))).toMatch(/^[0-9a-f]{64}$/);
  });

  it('ignores item order, ids and normalizable differences', () => {
    const h = contentHash(docOf([a, b]));
    expect(contentHash(docOf([b, a]))).toBe(h);
    expect(
      contentHash(
        docOf([
          typed('z', ' مصر ', 'قاهره'),
          typed('y', 'السعوديه', 'الرياض!'),
        ]),
      ),
    ).toBe(h);
  });

  it('changes with the format, a prompt or an answer', () => {
    const h = contentHash(docOf([a]));
    expect(contentHash(docOf([a], 'SLIDESHOW'))).not.toBe(h);
    expect(contentHash(docOf([typed('a', 'ليبيا', 'القاهرة')]))).not.toBe(h);
    expect(contentHash(docOf([typed('a', 'مصر', 'الإسكندرية')]))).not.toBe(h);
  });

  it('falls back to correctOptionId, then an empty answer', () => {
    const mcq = (correctOptionId?: string): Item => ({
      id: 'm',
      prompt: { kind: 'text', text: 'q' },
      input: { kind: 'mcq', correctOptionId },
    });
    const noPrompt: Item = {
      id: 'n',
      prompt: { kind: 'image', mediaId: 'x' },
      input: { kind: 'tap_region' },
    };
    const h1 = contentHash(docOf([mcq('o1')]));
    expect(contentHash(docOf([mcq('o2')]))).not.toBe(h1);
    expect(contentHash(docOf([mcq()]))).not.toBe(h1);
    expect(() => contentHash(docOf([noPrompt]))).not.toThrow();
  });
});

describe('coerceDraft', () => {
  const check = jest.fn((_doc: QuizDocument, _format: QuizFormat) => [
    'schema says no',
  ]);
  beforeEach(() => check.mockClear());

  it('forces version and format and returns the schema check result', () => {
    const input = {
      ...docOf([typed('a', 'q', 'a')]),
      version: 2,
      format: 'MAP',
    } as unknown as QuizDocument;
    const { doc, errors } = coerceDraft(input, 'CLASSIC', check);
    expect(doc.version).toBe(1);
    expect(doc.format).toBe('CLASSIC');
    expect(errors).toEqual(['schema says no']);
    expect(check).toHaveBeenCalledWith(doc, 'CLASSIC');
  });

  it.each(Object.keys(FORMAT_INPUTS) as QuizFormat[])(
    'fills missing settings and items for %s',
    (format) => {
      const { doc } = coerceDraft({} as QuizDocument, format, () => []);
      const first = FORMAT_INPUTS[format][0];
      expect(doc.settings.defaultInput).toBe(first);
      expect(doc.settings.allowedInputs).toEqual([first]);
      expect(doc.items).toEqual([]);
    },
  );

  it('replaces a defaultInput the format does not allow', () => {
    const { doc } = coerceDraft(
      docOf([], 'ORDER_UP', { defaultInput: 'typed', allowedInputs: [] }),
      'ORDER_UP',
      () => [],
    );
    expect(doc.settings.defaultInput).toBe('drag_order');
    expect(doc.settings.allowedInputs).toEqual(['drag_order']);
  });

  it('keeps an allowed defaultInput and drops disallowed inputs', () => {
    const { doc } = coerceDraft(
      docOf([], 'CLASSIC', {
        defaultInput: 'voice',
        allowedInputs: ['voice', 'drag_order', 'tap_region', 'typed'],
      }),
      'CLASSIC',
      () => [],
    );
    expect(doc.settings.defaultInput).toBe('voice');
    expect(doc.settings.allowedInputs).toEqual(['voice', 'typed']);
  });

  it('moves a format-allowed defaultInput into the allowed list it was not in', () => {
    const { doc } = coerceDraft(
      docOf([typed('a', 'q', 'a')], 'CLASSIC', {
        defaultInput: 'mcq',
        allowedInputs: ['typed'],
      }),
      'CLASSIC',
      () => [],
    );
    expect(doc.settings.defaultInput).toBe('typed');
    expect(doc.settings.allowedInputs).toEqual(['typed']);
    expect(validateDocumentSemantics(doc)).toEqual([]);
  });

  it('keeps a defaultInput that an item brings into the allowed list', () => {
    const { doc } = coerceDraft(
      docOf(
        [
          {
            id: 'b',
            prompt: { kind: 'text', text: 'q' },
            input: {
              kind: 'mcq',
              options: [
                { id: 'o1', text: 'x' },
                { id: 'o2', text: 'y' },
              ],
              correctOptionId: 'o1',
            },
          },
        ],
        'CLASSIC',
        { defaultInput: 'mcq', allowedInputs: ['typed'] },
      ),
      'CLASSIC',
      () => [],
    );
    expect(doc.settings.defaultInput).toBe('mcq');
    expect(doc.settings.allowedInputs).toEqual(['typed', 'mcq']);
    expect(validateDocumentSemantics(doc)).toEqual([]);
  });

  it('adds item kinds the format allows and never a disallowed one', () => {
    const items: Item[] = [
      typed('a', 'q', 'a'),
      { id: 'b', prompt: { kind: 'text' }, input: { kind: 'mcq' } },
      { id: 'c', prompt: { kind: 'text' }, input: { kind: 'mcq' } },
      { id: 'd', prompt: { kind: 'text' }, input: { kind: 'drag_order' } },
    ];
    const { doc } = coerceDraft(
      docOf(items, 'CLASSIC', { allowedInputs: ['typed'] }),
      'CLASSIC',
      () => [],
    );
    expect(doc.settings.allowedInputs).toEqual(['typed', 'mcq']);
  });

  it('fills blank item ids by position and keeps given ones', () => {
    const { doc } = coerceDraft(
      docOf([
        typed('', 'q1', 'a'),
        typed('keep', 'q2', 'b'),
        { ...typed('x', 'q3', 'c'), id: undefined as unknown as string },
      ]),
      'CLASSIC',
      () => [],
    );
    expect(doc.items.map((i) => i.id)).toEqual(['i1', 'keep', 'i3']);
  });

  it('preserves other settings and never mutates the input', () => {
    const input = docOf([typed('', 'q', 'a')], 'CLASSIC', {
      allowedInputs: ['typed', 'drag_order'],
      timeLimitSec: 90,
      shuffleItems: true,
    });
    const before = JSON.stringify(input);
    const { doc } = coerceDraft(input, 'CLASSIC', () => []);
    expect(doc.settings.timeLimitSec).toBe(90);
    expect(doc.settings.shuffleItems).toBe(true);
    expect(JSON.stringify(input)).toBe(before);
  });
});
