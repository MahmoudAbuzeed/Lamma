import type { QuizDocument } from '../quiz/quiz-document';
import {
  foldWord,
  hasTashkil,
  stemsOf,
  stripMarks,
  textFields,
  tokensOf,
  walkText,
} from './policy-text';

const FATHA = String.fromCodePoint(0x64e);
const SHADDA = String.fromCodePoint(0x651);
const TATWEEL = String.fromCodePoint(0x640);

const doc = (): QuizDocument =>
  ({
    version: 1,
    format: 'CLASSIC',
    settings: {},
    columns: [{ id: 'c1', label: 'العاصمة' }],
    media: [{ id: 'm1', alt: 'صورة' }],
    pool: [{ id: 'p1', text: 'من المجموعة' }],
    buckets: [{ id: 'b1', text: 'سلة' }],
    regions: [{ id: 'EG', label: 'مصر' }],
    grid: { clues: { across: [{ itemId: 'i1', text: 'أفقي' }], down: [] } },
    items: [
      {
        id: 'i1',
        prompt: { kind: 'text', text: 'السؤال' },
        input: {
          kind: 'mcq',
          options: [{ id: 'a', text: 'اختيار' }],
          range: { unit: 'كم' },
        },
        answer: { canonical: 'الجواب', display: 'المعروض', aliases: ['بديل'] },
        hint: 'تلميح',
        explanation: 'شرح',
        group: 'مجموعة',
        columns: { c1: 'القاهرة' },
      },
    ],
  }) as unknown as QuizDocument;

describe('policy text', () => {
  it('strips marks and tatweel, and knows a vowelled text', () => {
    const word = `ك${FATHA}ت${TATWEEL}${SHADDA}ب`;
    expect(stripMarks(word)).toBe('كتب');
    expect(hasTashkil(word)).toBe(true);
    expect(hasTashkil('كتب')).toBe(false);
  });

  it('folds the alefs and nothing else', () => {
    expect(foldWord('إله')).toBe('اله');
    expect(foldWord('آلة')).toBe('الة');
    expect(foldWord('ISRAEL')).toBe('israel');
  });

  it('gives each word its place', () => {
    const text = 'في «القدس»، سنة 1187!';
    const tokens = tokensOf(text);
    expect(tokens.map((t) => t.raw)).toEqual(['في', 'القدس', 'سنة', '1187']);
    for (const t of tokens) expect(text.slice(t.start, t.end)).toBe(t.raw);
    expect(tokensOf(`${FATHA} ،`)).toEqual([]);
  });

  it('takes the particles off the front of a word', () => {
    expect(stemsOf('وبالكنيسة')).toEqual(
      expect.arrayContaining(['وبالكنيسة', 'بالكنيسة', 'كنيسة']),
    );
    expect(stemsOf('للكنيست')).toContain('كنيست');
    // Never down to a word of two letters: «ورع» is not «رع».
    expect(stemsOf('ورع')).not.toContain('رع');
  });

  it('walks every string a player reads', () => {
    const fields = textFields(doc(), {
      title: 'العنوان',
      description: 'الوصف',
      tags: ['وسم'],
    });
    expect(fields.map((f) => f.path)).toEqual([
      'title',
      'description',
      'tags[0]',
      'columns[0].label',
      'media[0].alt',
      'pool[0].text',
      'buckets[0].text',
      'regions[0].label',
      'grid.clues.across[0].text',
      'items[0].prompt.text',
      'items[0].input.options[0].text',
      'items[0].input.range.unit',
      'items[0].answer.canonical',
      'items[0].answer.display',
      'items[0].answer.aliases[0]',
      'items[0].hint',
      'items[0].explanation',
      'items[0].group',
      'items[0].columns.c1',
    ]);
    expect(fields.find((f) => f.path.endsWith('hint'))?.itemId).toBe('i1');
    expect(textFields()).toEqual([]);
  });

  it('writes back what the visit returns', () => {
    const d = doc();
    const meta = { title: 'العنوان', description: 'الوصف', tags: ['وسم'] };
    walkText(d, meta, (field) => `${field.text}!`);
    expect(meta).toEqual({
      title: 'العنوان!',
      description: 'الوصف!',
      tags: ['وسم!'],
    });
    const item = d.items[0];
    expect(item.prompt.text).toBe('السؤال!');
    expect(item.input.options?.[0].text).toBe('اختيار!');
    expect(item.answer).toEqual({
      canonical: 'الجواب!',
      display: 'المعروض!',
      aliases: ['بديل!'],
    });
    expect(item.explanation).toBe('شرح!');
    expect(item.columns).toEqual({ c1: 'القاهرة!' });
    expect(d.regions?.[0].label).toBe('مصر!');
    expect(d.grid?.clues?.across?.[0].text).toBe('أفقي!');
  });

  it('skips empty strings and what is not a string', () => {
    const d = doc();
    d.items[0].hint = '  ';
    (d.items[0] as unknown as { explanation: unknown }).explanation = 7;
    const paths = textFields(d).map((f) => f.path);
    expect(paths).not.toContain('items[0].hint');
    expect(paths).not.toContain('items[0].explanation');
  });
});
