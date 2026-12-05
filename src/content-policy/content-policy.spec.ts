import type { QuizDocument } from '../quiz/quiz-document';
import { AyahIndex } from './ayah';
import {
  CONTENT_RULES_PROMPT,
  POLICY_CODES,
  checkContent,
  describeChange,
  describeHit,
  isQuranicCategory,
} from './content-policy';
import { hasTashkil, stripMarks } from './policy-text';
import { quranIndex } from './quran-corpus';

let index: AyahIndex;
beforeAll(() => {
  index = quranIndex();
});

interface Q {
  q: string;
  options?: string[];
  answer?: string;
  aliases?: string[];
  fact?: string;
}

const docOf = (...questions: Q[]): QuizDocument =>
  ({
    version: 1,
    format: 'CLASSIC',
    settings: {},
    items: questions.map((x, i) => ({
      id: `i${i + 1}`,
      prompt: { kind: 'text', text: x.q },
      ...(x.options
        ? {
            input: {
              kind: 'mcq',
              options: x.options.map((text, k) => ({ id: `o${k + 1}`, text })),
              correctOptionId: 'o1',
            },
          }
        : {
            input: { kind: 'typed' },
            answer: { canonical: x.answer ?? '', aliases: x.aliases ?? [] },
          }),
      ...(x.fact && { explanation: x.fact }),
    })),
  }) as unknown as QuizDocument;

const check = (...questions: Q[]) =>
  checkContent({ doc: docOf(...questions) }, index);
const optionsOf = (doc: QuizDocument | undefined, at = 0) =>
  (doc?.items[at].input?.options ?? []).map((o) => o.text);

describe('Palestine only', () => {
  it('refuses a question that names Israel, wherever it does', () => {
    const result = check(
      { q: 'ما عاصمة إسرائيل؟', options: ['أ', 'ب', 'ج', 'د'] },
      { q: 'أين تقع يافا؟', options: ['فلسطين', 'إسرائيل', 'لبنان', 'مصر'] },
      { q: 'من بنى السد العالي؟', answer: 'مصر', fact: 'بعد حرب مع اسرائيل' },
    );
    expect(result.blocked).toEqual([
      expect.objectContaining({
        rule: 'palestine',
        level: 'block',
        code: 'israel_named',
        path: 'items[0].prompt.text',
        itemId: 'i1',
      }),
      expect.objectContaining({ path: 'items[1].input.options[1].text' }),
      expect.objectContaining({ path: 'items[2].explanation', itemId: 'i3' }),
    ]);
    expect(result.changes).toEqual([]);
  });

  it('reads the title, the description and the tags', () => {
    const result = checkContent(
      {
        title: 'مدن إسرائيل',
        description: 'Cities of Israel',
        tags: ['جغرافيا', 'israel'],
      },
      index,
    );
    expect(result.doc).toBeUndefined();
    expect(result.blocked.map((h) => h.path)).toEqual([
      'title',
      'description',
      'tags[1]',
    ]);
    expect(result.blocked.every((h) => h.itemId === undefined)).toBe(true);
  });

  it("lets the Quran's own words stand", () => {
    const result = check(
      { q: 'كم سنة تاه بنو إسرائيل في الصحراء؟', answer: '40' },
      {
        q: 'أكمل الآية: «كل الطعام كان حلا لبني إسرائيل إلا ما حرم إسرائيل على نفسه»',
        answer: 'من قبل أن تنزل التوراة',
      },
    );
    expect(result.blocked).toEqual([]);
    // The ayah in the question, and the answer that completes it.
    expect(result.changes.map((c) => c.path)).toEqual([
      'items[1].prompt.text',
      'items[1].answer.canonical',
    ]);
  });

  it('refuses the flag and the map region', () => {
    const doc = docOf({ q: 'علم أي بلد هذا؟ 🇮🇱', answer: 'فلسطين' });
    doc.regions = [
      { id: 'PS', label: 'فلسطين', svgId: 'PS' },
      { id: 'IL', label: 'x', svgId: 'ISR' },
    ] as QuizDocument['regions'];
    doc.items[0].regionId = 'il-ta';
    const result = checkContent({ doc }, index);
    expect(result.blocked).toEqual([
      expect.objectContaining({ code: 'israel_named', term: 'flag' }),
      expect.objectContaining({ code: 'israel_region', path: 'regions[1].id' }),
      expect.objectContaining({ path: 'regions[1].svgId', term: 'ISR' }),
      expect.objectContaining({ path: 'items[0].regionId', itemId: 'i1' }),
    ]);
    expect(
      check({ q: 'علم أي بلد هذا؟ 🇵🇸', answer: 'فلسطين' }).blocked,
    ).toEqual([]);
  });

  it('leaves what only may speak of it to a reader', () => {
    const result = check({
      q: 'في أي سنة وقعت اتفاقية كامب ديفيد؟',
      answer: '1978',
    });
    expect(result.blocked).toEqual([]);
    expect(result.review).toEqual([
      expect.objectContaining({
        rule: 'palestine',
        level: 'review',
        code: 'israel_implied',
      }),
    ]);
  });
});

describe('religion is Islam only', () => {
  it('refuses a god, a feast and a scripture that are not', () => {
    const result = check(
      { q: 'من هو إله البحر عند الإغريق؟', answer: 'بوسيدون' },
      { q: 'في أي شهر يأتي الكريسماس؟', answer: 'ديسمبر' },
      { q: 'كم سفرا في العهد القديم؟', answer: '39' },
    );
    expect(result.blocked.map((h) => [h.itemId, h.rule, h.code])).toEqual(
      expect.arrayContaining([
        ['i1', 'religion', 'other_god'],
        ['i2', 'religion', 'other_feast'],
        ['i3', 'religion', 'other_scripture'],
      ]),
    );
    expect(new Set(result.blocked.map((h) => h.itemId))).toEqual(
      new Set(['i1', 'i2', 'i3']),
    );
  });

  it('leaves a place to a reader and the shahada alone', () => {
    const result = check(
      { q: 'في أي مدينة تقع كنيسة نوتردام؟', answer: 'باريس' },
      { q: 'ما معنى «لا إله إلا الله»؟', answer: 'التوحيد' },
      { q: 'ما هي آلة العود؟', answer: 'آلة موسيقية' },
    );
    expect(result.blocked).toEqual([]);
    expect(result.review.map((h) => [h.itemId, h.code])).toEqual([
      ['i1', 'other_religion'],
    ]);
  });
});

describe('an ayah is written with its tashkil', () => {
  it('vowels what a question, a fact and an answer quote', () => {
    const before = docOf({
      q: 'في أي سورة جاء قوله تعالى: «إنا أعطيناك الكوثر»؟',
      options: ['الكوثر', 'الماعون', 'النصر', 'الفيل'],
      fact: 'قال تعالى: «فصل لربك وانحر» (الكوثر: 2).',
    });
    const copy = JSON.stringify(before);
    const result = checkContent({ doc: before }, index);
    expect(JSON.stringify(before)).toBe(copy);
    expect(result.blocked).toEqual([]);
    expect(result.review).toEqual([]);
    expect(result.changes.map((c) => c.path)).toEqual([
      'items[0].prompt.text',
      'items[0].explanation',
    ]);
    const item = result.doc!.items[0];
    expect(hasTashkil(item.prompt.text!)).toBe(true);
    expect(stripMarks(item.prompt.text!)).toBe(before.items[0].prompt.text);
    expect(stripMarks(item.explanation!)).toBe(before.items[0].explanation);
    expect(result.changes[0]).toEqual({
      path: 'items[0].prompt.text',
      itemId: 'i1',
      before: before.items[0].prompt.text,
      after: item.prompt.text,
    });
    // Surah names are not ayahs.
    expect(optionsOf(result.doc)).toEqual(optionsOf(before));

    const again = checkContent({ doc: result.doc }, index);
    expect(again.changes).toEqual([]);
    expect(again.doc).toEqual(result.doc);
  });

  it('lists every field that quotes the mushaf, vowelled or not', () => {
    const bare = docOf(
      {
        q: 'في أي سورة جاء قوله تعالى: «إنا أعطيناك الكوثر»؟',
        options: ['الكوثر', 'الماعون', 'النصر', 'الفيل'],
      },
      { q: 'ما عاصمة مصر؟', answer: 'القاهرة' },
    );
    const first = checkContent({ doc: bare }, index);
    const quote = { path: 'items[0].prompt.text', itemId: 'i1' };
    expect(first.quotes).toEqual([quote]);
    // Nothing is left to vowel, and the quote is still one.
    const second = checkContent({ doc: first.doc }, index);
    expect(second.changes).toEqual([]);
    expect(second.quotes).toEqual([quote]);
    expect(
      checkContent({ title: 'قال تعالى: «إنا أعطيناك الكوثر»' }, index).quotes,
    ).toEqual([{ path: 'title' }]);
  });

  it('vowels the choices all together', () => {
    const result = check({
      q: 'ما الآية الأولى من سورة الإخلاص؟',
      options: [
        'قل هو الله أحد',
        'قل أعوذ برب الفلق',
        'قل أعوذ برب الناس',
        'قل يا أيها الكافرون',
      ],
    });
    expect(result.review).toEqual([]);
    expect(result.changes).toHaveLength(4);
    const options = optionsOf(result.doc);
    expect(options.every(hasTashkil)).toBe(true);
    expect(options.map(stripMarks)[0]).toBe('قل هو الله أحد');
  });

  it('reads a short choice as an ayah beside one that is', () => {
    const result = check({
      q: 'بأي آية تبدأ سورة الفاتحة بعد البسملة؟',
      options: [
        'الحمد لله رب العالمين',
        'مالك يوم الدين',
        'إياك نعبد',
        'الحمد لله',
      ],
    });
    expect(result.review).toEqual([]);
    expect(optionsOf(result.doc).every(hasTashkil)).toBe(true);
  });

  it('reports a real ayah beside words that are not one, and vowels neither', () => {
    const question = {
      q: 'ما الآية الأولى من سورة الإخلاص؟',
      options: [
        'قل هو الله أحد',
        'قل هو الرحمن الواحد',
        'قل أعوذ برب الناس',
        'الله لا شريك له في الملك',
      ],
    };
    const result = check(question);
    expect(result.blocked).toEqual([]);
    expect(result.review).toEqual([
      {
        rule: 'ayah',
        level: 'review',
        code: 'ayah_mixed_choices',
        path: 'items[0].input.options',
        itemId: 'i1',
      },
    ]);
    expect(optionsOf(result.doc)).toEqual(question.options);
    expect(result.changes).toEqual([]);
  });

  it('does not take everyday choices for ayahs', () => {
    const result = check(
      {
        q: 'ماذا يقول المسلم عند الذبح؟',
        options: ['الله أكبر', 'الحمد لله', 'سبحان الله', 'أستغفر الله'],
      },
      {
        q: 'متى يبدأ الصيام؟',
        options: ['قبل صلاة الفجر', 'بعد العصر', 'عند المغرب', 'كل يوم'],
      },
    );
    expect(result).toMatchObject({ blocked: [], review: [], changes: [] });
  });

  it('reads every question of a quiz about the Quran as speaking of it', () => {
    const doc = docOf({
      q: 'ماذا قال موسى لأهله؟',
      options: [
        'إني آنست نارا',
        'ادخلوها بسلام آمنين',
        'والنجم إذا هوى',
        'ولها عرش عظيم',
      ],
    });
    // Three words nobody announced are as likely the writer's own.
    expect(checkContent({ doc }, index)).toMatchObject({
      review: [],
      changes: [],
    });
    const quranic = checkContent({ doc, quranic: true }, index);
    expect(quranic.review).toEqual([]);
    expect(quranic.changes).toHaveLength(4);
  });

  it('keeps a typed answer matching what players type', () => {
    const same = check({
      q: 'أكمل الآية: «إنا أعطيناك ...»',
      answer: 'الكوثر',
    });
    expect(same.doc!.items[0].answer!.canonical).toBe('الكوثر');

    const whole = check({
      q: 'اكتب الآية الأولى من سورة الكوثر',
      answer: 'إنا أعطيناك الكوثر',
      aliases: ['انا اعطيناك الكوثر'],
    });
    const answer = whole.doc!.items[0].answer!;
    expect(hasTashkil(answer.canonical)).toBe(true);
    expect(stripMarks(answer.canonical)).toBe('إنا أعطيناك الكوثر');
    expect(answer.aliases).toEqual(['انا اعطيناك الكوثر']);

    // The mushaf spells «داوود»: the key would change, so the wording goes beside it.
    const spelled = check({
      q: 'اكتب الآية التي ذكرت الزبور في سورة النساء',
      answer: 'وآتينا داود زبورا',
    });
    const kept = spelled.doc!.items[0].answer!;
    expect(kept.canonical).toBe('وآتينا داود زبورا');
    expect(stripMarks(kept.display!)).toBe('وآتينا داوود زبورا');
    expect(spelled.changes.map((c) => c.path)).toEqual([
      'items[0].answer.display',
    ]);
  });

  it('never rewrites a title, a description or a tag', () => {
    const result = checkContent(
      {
        doc: docOf({ q: 'سؤال', answer: 'جواب' }),
        title: 'قال تعالى: «إنا أعطيناك الكوثر»',
        description: 'قال تعالى: «إنا أعطيناك الكوثر»',
        tags: ['إنا أعطيناك الكوثر'],
        quranic: true,
      },
      index,
    );
    expect(result).toMatchObject({ blocked: [], review: [], changes: [] });
  });

  it('reports a quote that is not the mushaf and a wrong citation', () => {
    const result = check(
      {
        q: 'س',
        answer: 'ج',
        fact: 'قال تعالى: «هذا كلام ليس من المصحف أبدا».',
      },
      {
        q: 'س',
        answer: 'ج',
        fact: 'قال تعالى: «ولا تنقصوا المكيال والميزان» (هود: 85).',
      },
    );
    expect(result.blocked).toEqual([]);
    expect(result.review.map((h) => [h.itemId, h.rule, h.code])).toEqual([
      ['i1', 'ayah', 'ayah_unmatched'],
      ['i2', 'ayah', 'ayah_citation'],
    ]);
    // The words are the mushaf's all the same.
    expect(result.changes.map((c) => c.itemId)).toEqual(['i2']);
  });
});

describe('what a hit says', () => {
  it('names the place, the rule and the words', () => {
    expect(
      describeHit({
        rule: 'palestine',
        level: 'block',
        code: 'israel_named',
        path: 'items[3].prompt.text',
        itemId: 'q1',
        term: 'إسرائيل',
      }),
    ).toBe(
      'items[3].prompt.text (q1): names Israel: Lamma knows Palestine only («إسرائيل»)',
    );
    expect(
      describeHit({
        rule: 'religion',
        level: 'review',
        code: 'other_religion',
        path: 'title',
      }),
    ).toBe('title: may be about a religion other than Islam');
    for (const code of POLICY_CODES)
      expect(
        describeHit({ rule: 'ayah', level: 'review', code, path: 'title' }),
      ).not.toContain('undefined');
    expect(new Set(POLICY_CODES).size).toBe(POLICY_CODES.length);
  });

  it('says how an ayah is to be written', () => {
    expect(
      describeChange({
        path: 'items[0].explanation',
        itemId: 'q1',
        before: 'a',
        after: 'b',
      }),
    ).toBe(
      'items[0].explanation (q1): write the ayah with its tashkil, as the mushaf does («b»)',
    );
    expect(describeChange({ path: 'p', before: 'a', after: 'b' })).toMatch(
      /^p: /,
    );
  });
});

describe('the rules as told', () => {
  it('knows the categories that quote the Quran', () => {
    expect(isQuranicCategory('religion', 'quran')).toBe(true);
    expect(isQuranicCategory('history', 'islamic-history')).toBe(true);
    expect(isQuranicCategory('culture', 'ramadan')).toBe(true);
    expect(isQuranicCategory('sports', 'football')).toBe(false);
    expect(isQuranicCategory(null, undefined)).toBe(false);
  });

  it('gives the models all three', () => {
    expect(CONTENT_RULES_PROMPT).toContain('Religion is Islam only');
    expect(CONTENT_RULES_PROMPT).toContain('with full tashkil');
    expect(CONTENT_RULES_PROMPT).toContain('Palestine only');
    expect(
      checkContent({ description: CONTENT_RULES_PROMPT }, index).blocked,
    ).not.toEqual([]);
  });
});
