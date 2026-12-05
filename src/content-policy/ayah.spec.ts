import {
  AyahIndex,
  buildAyahIndex,
  citationsOf,
  findAyahs,
  hasQuranCue,
  isVowelled,
  surahNumber,
  vowelText,
} from './ayah';
import { hasTashkil, stripMarks } from './policy-text';
import { quranIndex } from './quran-corpus';

const DAGGER_ALEF = String.fromCodePoint(0x670);

let index: AyahIndex;
beforeAll(() => {
  index = quranIndex();
});

/** The mushaf's wording of a run of words, looked up by its bare letters. */
function mushaf(bare: string, surah: number, ayah: number): string {
  const want = bare.split(' ');
  for (let at = 0; at + want.length <= index.words.length; at++) {
    if (index.surah[at] !== surah || index.ayah[at] !== ayah) continue;
    const here = index.words.slice(at, at + want.length);
    if (here.every((w, i) => stripMarks(w) === want[i])) return here.join(' ');
  }
  throw new Error(`not in ${surah}:${ayah}: ${bare}`);
}

const one = (text: string, context = {}) => {
  const found = findAyahs(text, index, context);
  expect(found.problems).toEqual([]);
  expect(found.spans).toHaveLength(1);
  return found.spans[0];
};

describe('the index of the mushaf', () => {
  it('reads one ayah a line and leaves the opening basmala out', () => {
    const small = buildAyahIndex(
      [
        '1|1|بسم الله الرحمن الرحيم',
        '1|2|الحمد لله رب العالمين',
        '2|1|بسم الله الرحمن الرحيم الم',
        '9|1|براءة من الله ورسوله',
        '',
        '# a licence line',
      ].join('\n'),
    );
    expect(small.ayahs).toBe(4);
    expect(small.words).toHaveLength(13);
    // «الم» is ayah 1 of al-Baqarah by itself.
    expect(small.words[8]).toBe('الم');
    expect([...small.oneWordAyahs]).toEqual([8]);
    expect(small.surah[8]).toBe(2);
    expect(small.byPair.get('الحمد لله')).toEqual([4]);
    expect(small.byWord.get('الله')).toEqual([1, 11]);
  });

  it('knows the surahs by their names', () => {
    expect(surahNumber('البقرة')).toBe(2);
    expect(surahNumber('آل عمران')).toBe(3);
    expect(surahNumber('الإسراء')).toBe(17);
    expect(surahNumber('بني إسرائيل')).toBe(17);
    expect(surahNumber('الناس')).toBe(114);
    expect(surahNumber('القاهرة')).toBe(0);
  });

  it('reads citations', () => {
    expect(citationsOf('كما في (البقرة: 255)')).toEqual([
      { surah: 2, ayah: 255 },
    ]);
    expect(citationsOf('(هود 84)')).toEqual([{ surah: 11, ayah: 84 }]);
    expect(citationsOf('(الكهف: 60-82)')).toEqual([
      { surah: 18, ayah: 60, ayahEnd: 82 },
    ]);
    expect(citationsOf('(سورة طه)')).toEqual([{ surah: 20 }]);
    expect(citationsOf('في سورة آل عمران')).toEqual([{ surah: 3 }]);
    expect(citationsOf('الآية 38 من سورة القصص')).toEqual([
      { surah: 28, ayah: 38 },
    ]);
    expect(citationsOf('سورة يوسف الآية 4')).toEqual([{ surah: 12, ayah: 4 }]);
    // A name alone in brackets is a person as often as a surah.
    expect(citationsOf('النبي محمد (ص) ولد في مكة (محمد)')).toEqual([]);
  });
});

describe('what speaks of the Quran', () => {
  it.each(['في الآية', 'آية الكرسي', 'سورة البقرة', 'في القرآن', 'قال تعالى'])(
    'does: %s',
    (text) => expect(hasQuranCue(text)).toBe(true),
  );

  it.each(['اسمها إيه؟', 'ده ايه', 'سور الصين العظيم', 'آلة موسيقية', ''])(
    'does not: %s',
    (text) => expect(hasQuranCue(text)).toBe(false),
  );
});

describe('finding ayahs', () => {
  it('vowels a quote announced by «قال تعالى:»', () => {
    const text = 'قال تعالى: إنا أعطيناك الكوثر.';
    const span = one(text);
    expect(span).toMatchObject({ surah: 108, ayah: 1, words: 3 });
    expect(span.vowelled).toBe(mushaf('إنا أعطيناك الكوثر', 108, 1));
    expect(hasTashkil(span.vowelled)).toBe(true);
    expect(text.slice(span.start, span.end)).toBe('إنا أعطيناك الكوثر');
    expect(vowelText(text, [span])).toBe(`قال تعالى: ${span.vowelled}.`);
  });

  it('follows the colon past a few words', () => {
    const span = one('قال تعالى على لسان الهدهد: ولها عرش عظيم، في سورة النمل');
    expect(span).toMatchObject({ surah: 27, ayah: 23, words: 3 });
  });

  it('takes two quoted words when the text speaks of the Quran', () => {
    const span = one('في أي سورة جاءت عبارة «فصبر جميل»؟');
    expect(span.surah).toBe(12);
    expect(stripMarks(span.vowelled)).toBe('فصبر جميل');
    expect(findAyahs('شعاره في الحياة «فصبر جميل» دائما', index).spans).toEqual(
      [],
    );
  });

  it('takes three quoted words anywhere', () => {
    const span = one('كتب على الباب «ادخلوها بسلام آمنين» بخط جميل');
    expect(span).toMatchObject({ surah: 15, ayah: 46 });
  });

  it('takes one word straight after «قال تعالى», or an ayah of one word', () => {
    expect(one('قال تعالى: «مدهامتان»')).toMatchObject({ surah: 55, ayah: 64 });
    expect(one('في أي سورة الآية «مدهامتان»؟')).toMatchObject({ surah: 55 });
    expect(findAyahs('معنى الآية «الكتاب» واضح', index).spans).toEqual([]);
  });

  it('reads on after «قال تعالى» with no colon when the words are the mushaf', () => {
    const span = one('قال تعالى إنا أعطيناك الكوثر فصل لربك وانحر ثم ختم');
    expect(span).toMatchObject({ surah: 108, ayah: 1, words: 6 });
  });

  it('claims nothing for a question about what was said', () => {
    for (const text of [
      'ماذا قال الله لموسى حين طلب أن يراه؟',
      'ماذا قال الله ليحيى وهو صغير؟',
      'مين اللي قال الله إنها هتصيبها اللي أصاب القوم؟',
      'قال تعالى عن المنافقين كلاما شديدا',
    ])
      expect(findAyahs(text, index)).toEqual({ spans: [], problems: [] });
  });

  it('reports a quote that is not the mushaf', () => {
    const found = findAyahs(
      'قال تعالى: وجعلني مباركا أينما كنت وأوصاني بالصلاة (مريم: 31).',
      index,
    );
    expect(found.spans).toEqual([]);
    expect(found.problems.map((p) => p.code)).toEqual(['ayah_unmatched']);
    expect(
      findAyahs('قال تعالى: «هذا كلام ليس من المصحف أبدا»', index).problems,
    ).toHaveLength(1);
  });

  it('lets an announced quote end at a comma', () => {
    const span = one('قال تعالى: أنا أحيي وأميت، فقال إبراهيم ما قال');
    expect(span).toMatchObject({ surah: 2, ayah: 258, words: 3 });
  });

  it('checks the surah and number a text gives', () => {
    const right = findAyahs(
      'قال تعالى: «ولا تنقصوا المكيال والميزان» (هود: 84).',
      index,
    );
    expect(right.problems).toEqual([]);
    const wrong = findAyahs(
      'قال تعالى: «ولا تنقصوا المكيال والميزان» (هود: 85).',
      index,
    );
    expect(wrong.spans).toHaveLength(1);
    expect(wrong.problems.map((p) => p.code)).toEqual(['ayah_citation']);
    expect(wrong.problems[0].detail).toContain('(11:84)');
  });

  it('asks which place is meant when the vowels differ, and takes the answer', () => {
    const open = findAyahs('قال تعالى: «رب العالمين»', index);
    expect(open.spans).toEqual([]);
    expect(open.problems.map((p) => p.code)).toEqual(['ayah_ambiguous']);
    const cited = one('قال تعالى: «رب العالمين» (الفاتحة: 2)');
    expect(cited.vowelled).toBe(mushaf('رب العالمين', 1, 2));
    const written = one(`قال تعالى: «${cited.vowelled}»`);
    expect(written.vowelled).toBe(cited.vowelled);
    // A short phrase nobody announced is as likely the writer's own.
    expect(findAyahs('ذكرت «ليلة القدر» في أي سورة؟', index)).toEqual({
      spans: [],
      problems: [],
    });
  });

  it('reads a text it vowelled the same way again', () => {
    const text = 'في أي سورة جاءت «والنجم إذا هوى»؟';
    const first = findAyahs(text, index);
    const vowelled = vowelText(text, first.spans);
    expect(vowelled).not.toBe(text);
    expect(isVowelled(text, first.spans[0])).toBe(false);
    const again = findAyahs(vowelled, index);
    expect(again.spans).toHaveLength(1);
    expect(isVowelled(vowelled, again.spans[0])).toBe(true);
    expect(vowelText(vowelled, again.spans)).toBe(vowelled);
    // Once vowelled as the mushaf, two words are a quote with no cue at all.
    const two = mushaf('فصبر جميل', 12, 18);
    expect(findAyahs(`شعاره «${two}» دائما`, index).spans).toHaveLength(1);
  });

  it('knows the spellings writers use', () => {
    expect(one('قال تعالى: وآتينا داود زبورا، في سورة النساء').vowelled).toBe(
      mushaf('وآتينا داوود زبورا', 4, 163),
    );
    expect(one('الآية «الله نور السموات والأرض»').words).toBe(4);
    // Pasted from an Uthmani mushaf: its small alef is a letter here.
    expect(one(`الآية «م${DAGGER_ALEF}لك يوم الدين»`).vowelled).toBe(
      mushaf('مالك يوم الدين', 1, 4),
    );
  });

  it('joins the parts of a quote cut by dots', () => {
    const found = findAyahs(
      'قال تعالى: «إنا أعطيناك الكوثر … إن شانئك هو الأبتر»',
      index,
    );
    expect(found.problems).toEqual([]);
    expect(found.spans.map((s) => s.ayah)).toEqual([1, 3]);
  });

  it('reads a whole choice by its length and by what is around it', () => {
    expect(one('قل هو الله أحد', { whole: true }).surah).toBe(112);
    const three = 'إني آنست نارا';
    expect(findAyahs(three, index, { whole: true }).spans).toEqual([]);
    expect(one(three, { whole: true, cue: true }).words).toBe(3);
    for (const text of ['الحمد لله', 'إلى المدينة', 'كل يوم', 'الله أكبر'])
      expect(findAyahs(text, index, { whole: true, cue: true })).toEqual({
        spans: [],
        problems: [],
      });
    // A whole choice is an ayah from end to end or not at all.
    expect(
      findAyahs('قل هو الله أحد وهذا كلامي', index, { whole: true }).spans,
    ).toEqual([]);
  });

  it('reads a short choice beside one that is an ayah', () => {
    const sibling = { whole: true, cue: true, sibling: true };
    expect(one('الحمد لله', sibling).surah).toBe(1);
    expect(one('واعلموا', sibling).words).toBe(1);
    expect(one('الم', sibling).vowelled).toBe('الم');
    // «الله أكبر» stands in the mushaf only with another sentence's vowels.
    expect(findAyahs('الله أكبر', index, sibling).spans).toEqual([]);
    // One word with two vowellings, and a word that is not there.
    expect(findAyahs('نبي', index, sibling).spans).toEqual([]);
    expect(findAyahs('كمبيوتر', index, sibling).spans).toEqual([]);
  });

  it('finds nothing in an empty text', () => {
    expect(findAyahs('', index)).toEqual({ spans: [], problems: [] });
    expect(findAyahs('؟!', index, { whole: true })).toEqual({
      spans: [],
      problems: [],
    });
  });
});
