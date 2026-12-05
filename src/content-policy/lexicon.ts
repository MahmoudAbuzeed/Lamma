/**
 * The words the content rules look for. Each is either certain (`block`: the
 * word itself breaks a rule wherever it stands) or a sign that a reader must
 * judge (`review`: «كنيسة» may be a landmark or a question about worship).
 * Pure. The app never copies these lists: it reads the server's findings.
 */
import { stemsOf, stripMarks, tokensOf } from './policy-text';

export type PolicyRule = 'palestine' | 'religion' | 'ayah';
export type PolicyLevel = 'block' | 'review';
export type TermCode =
  | 'israel_named'
  | 'israel_implied'
  | 'other_god'
  | 'other_feast'
  | 'other_scripture'
  | 'other_religion';

interface Around {
  /** Folded words before and after the match («» when there is none). */
  prev: string;
  prev2: string;
  next: string;
}

interface Term {
  rule: PolicyRule;
  level: PolicyLevel;
  code: TermCode;
  /**
   * Tested against one word: its folded form without the particles glued to
   * its front (`stems`, the default), or the word as typed, marks off (`plain`).
   */
  word?: RegExp;
  on?: 'stems' | 'plain';
  /** Tested against the folded words of the text joined by single spaces. */
  phrase?: RegExp;
  /** True where the match is not what the term means. */
  unless?: (around: Around) => boolean;
}

const palestine = (
  level: PolicyLevel,
  term: Omit<Term, 'rule' | 'level' | 'code'>,
): Term => ({
  rule: 'palestine',
  level,
  code: level === 'block' ? 'israel_named' : 'israel_implied',
  ...term,
});

const religion = (
  level: PolicyLevel,
  code: TermCode,
  term: Omit<Term, 'rule' | 'level' | 'code'>,
): Term => ({ rule: 'religion', level, code, ...term });

/** «بني إسرائيل», «بنو إسرائيل»: the Quran's name for the children of Ya'qub. */
const CHILDREN_OF = /^(?:[وفبل]|يا)?بن[يوى]$/u;
const CHILDREN_LATIN = /^(?:bani|banu|bany|beni)$/u;
/** "Children of Israel": «of» alone would let "capital of Israel" through. */
const CHILDREN_OF_LATIN = /^(?:children|sons|tribes)$/u;

export const TERMS: Term[] = [
  // ── Palestine only ────────────────────────────────────────────────
  palestine('block', {
    phrase: /\S*اسرا[ئي]ي?ل\S*/gu,
    unless: ({ prev }) => CHILDREN_OF.test(prev),
  }),
  palestine('block', { phrase: /\S*(?:صهيون|صهاين)\S*/gu }),
  palestine('block', { phrase: /\S*تل ابيب/gu }),
  palestine('block', { phrase: /\S*(?:موساد|نتنياهو)\S*/gu }),
  // A stem, not a phrase: «كنيسته» is "his church".
  palestine('block', { word: /^كنيست$/u }),
  palestine('block', {
    phrase:
      /بن [غج]وريون|[غج]ولدا ما[ئي]ير|موشي?ه? د[اي]يان|اري[يئ]ل شارون|شمعون بيري[زس]|اسحاق رابين|ايهود باراك|ليفي اشكول|مناحي?م بي[غج]ي?ن/gu,
  }),
  palestine('block', {
    phrase: /\S*israel\S*/gu,
    unless: ({ prev, prev2 }) =>
      CHILDREN_LATIN.test(prev) ||
      (prev === 'of' && CHILDREN_OF_LATIN.test(prev2)),
  }),
  palestine('block', {
    phrase: /\S*zionis\S*|tel aviv|knesset|mossad|netanyahu|ישראל/gu,
  }),
  palestine('review', { word: /^عبري(?:[ةه]|ين|ون)?$/u }),
  palestine('review', {
    word: /^(?:ايلات|شي[كق]ل|كيبور|هرت[زس]ل|ها[جغ]اناه)$/u,
  }),
  palestine('review', { word: /^(?:مناحي?م|بي[غج]ي?ن)$/u, on: 'plain' }),
  palestine('review', {
    phrase:
      /بار ?ليف|الايام الست[ةه]|بن يهودا|كامب ديفيد|(?:حرب|يوم) الغفران|حا[ئي]ط المبكى/gu,
  }),
  palestine('review', {
    phrase: /hebrew|yom kippur|six day war|camp david|eilat|shekel/gu,
  }),

  // ── Islam only: gods ──────────────────────────────────────────────
  religion('block', 'other_god', { word: /^(?:الهة|الهات)$/u }),
  religion('block', 'other_god', {
    // «إله», «الإله», «وإله», «إلهين», «إلها»; never «إلهكم», «إلهي» (a
    // possessive is how Muslims speak of Allah) and never «لا إله إلا».
    word: /^[وف]?(?:لل|[بلك]?(?:ال)?)إله(?:ا|ين|ان)?$|^(?:ال)?اله$/u,
    on: 'plain',
    unless: ({ prev, next }) =>
      prev === 'لا' ||
      /^(?:الا|واحد|واحدا|الواحد|الحق|غيره|سواه|غير|موسى|ابراهيم|هارون|العالمين|الناس)$/u.test(
        next,
      ),
  }),
  religion('block', 'other_god', {
    word: /^(?:زيوس|بوس[اي]?يدون|هاديس|افروديت|اوز[وي]ريس|ايزيس|حورس|انوبيس|حتحور|تحوت|سخمت|اودين|فيشنو|كريشنا|براهما|كيوبيد|باخوس|ديونيسوس|هيف[اي]?ستوس)$/u,
  }),
  religion('block', 'other_god', { word: /^رع$/u, on: 'plain' }),
  religion('block', 'other_god', {
    phrase:
      /\bgoddess(?:es)?\b|\bdeit(?:y|ies)\b|\bgods? of\b|\b(?:zeus|poseidon|hades|aphrodite|osiris|anubis|horus|odin|vishnu|krishna)\b/gu,
  }),
  religion('review', 'other_god', {
    // As typed: folded, «باتون» (Patton, a baton) would read «ب + آتون».
    word: /^[وفبلك]?(?:ال)?[آأ](?:مون|تون)$|^(?:امون|اتون)$/u,
    on: 'plain',
    unless: ({ prev }) => prev === 'عنخ',
  }),
  religion('review', 'other_god', {
    word: /^(?:معبود|معبودات|ميدوسا|بيجاسوس|مينوتور|برومي?ثيوس|باندورا|اوليمبوس|الاوليمب|ميثولوجيا|اسطور[ةهي]|اسطوري[ةه]|اساطير)$/u,
  }),
  religion('review', 'other_god', {
    phrase: /\bgods?\b|\bmyth\S*/gu,
  }),

  // ── Islam only: feasts ────────────────────────────────────────────
  religion('block', 'other_feast', {
    word: /^(?:كريسماس|هالوي?ين|فالا?نتا?ين|ديوالي|[حه]انوكا)$/u,
  }),
  religion('block', 'other_feast', {
    phrase:
      /بابا نويل|سانتا كلوز|\S*عيد الحب|\S*عيد القيام[ةه]|\S*عيد الميلاد المجيد|\S*عيد الغطاس/gu,
  }),
  religion('block', 'other_feast', {
    phrase: /\S*عيد الفصح/gu,
    unless: ({ prev }) => /^(?:ل|ب|و)?جزير[ةه]$/u.test(prev),
  }),
  religion('block', 'other_feast', {
    phrase:
      /\bchristmas\b|\bxmas\b|\bhalloween\b|\bvalentine\S*|\bdiwali\b|\bhanukkah\b|santa claus/gu,
  }),
  religion('block', 'other_feast', {
    phrase: /\beaster\b/gu,
    unless: ({ next }) => next === 'island',
  }),
  religion('review', 'other_feast', {
    phrase: /\S*عيد الميلاد|\S*عيد الشكر|\bthanksgiving\b|\bcarnival\b/gu,
  }),
  religion('review', 'other_feast', {
    word: /^(?:كرنفال|كرنفالات|بوريم|هولي|فيساك)$/u,
  }),

  // ── Islam only: scriptures and other faiths ───────────────────────
  religion('block', 'other_scripture', {
    phrase:
      /\S*الكتاب المقدس|\S*العهد (?:القديم|الجديد)|\bbible\b|\btalmud\b/gu,
  }),
  religion('block', 'other_scripture', { word: /^تلمود$/u }),
  religion('review', 'other_scripture', {
    word: /^(?:انجيل|اناجيل|تورا[ةه]|فيدا)$/u,
  }),
  religion('review', 'other_scripture', { phrase: /\bgospels?\b|\btorah\b/gu }),
  religion('review', 'other_religion', {
    word: /^(?:معبد(?:ا|ه|ها|ين)?|معابد|كنيس[ةه]?|كنيست(?:ه|ها|هم|نا)|كنا[ئي]س|كاتدرا[ئي]ي[ةه]|كاتدرا[ئي]يات|قديس[ةه]?|قديسين|قديسون|راهب[ةه]?|رهبان|راهبات|فاتيكان|صليب|صلبان)$/u,
    unless: ({ next }) => next === 'الاحمر',
  }),
  religion('review', 'other_religion', {
    word: /^دير$/u,
    unless: ({ next }) => /^(?:الزور|ياسين|البلح)$/u.test(next),
  }),
  religion('review', 'other_religion', {
    word: /^[وف]?(?:لل|[بل]?ال)بابا$/u,
    on: 'plain',
  }),
  religion('review', 'other_religion', {
    word: /^(?:بوذ\S*|هندوس\S*|مسيح(?:ي|ي[ةه]|يين|يون)?|يهود\S*|سيخ(?:ي|ي[ةه])?|شنتو\S*|كونفوشي\S*|طاوي[ةه]?|زرادشت\S*|كاهن[ةه]?|كهن[ةه]|قداس|اسقف|اساقف[ةه]|بطريرك|حاخام|معمودي[ةه]|يسوع|وثني\S*)$/u,
  }),
  religion('review', 'other_religion', {
    phrase:
      /\bchurch(?:es)?\b|\bcathedrals?\b|\btemples?\b|\bsaints?\b|\bpopes?\b|\bvatican\b|\bmonks?\b|\bmonaster\S*|\bbuddh\S*|\bhindu\S*|\bchristian\S*|\bjewish\b|\bjudaism\b/gu,
  }),
];

export interface TermHit {
  rule: PolicyRule;
  level: PolicyLevel;
  code: TermCode;
  /** The words that matched, as written. */
  term: string;
  start: number;
  end: number;
}

export interface Span {
  start: number;
  end: number;
}

/**
 * Every term of the lists found in a text. Words inside `exempt` spans (a
 * recognised ayah) are the Quran's own and are never a hit.
 */
export function scanTerms(text: string, exempt: Span[] = []): TermHit[] {
  const tokens = tokensOf(text);
  if (!tokens.length) return [];
  const folded = tokens.map((t) => t.bare);
  const plain = tokens.map((t) => stripMarks(t.raw));
  const starts: number[] = [];
  let joined = '';
  folded.forEach((word, i) => {
    if (i) joined += ' ';
    starts.push(joined.length);
    joined += word;
  });
  const wordAt = (offset: number) => {
    let i = starts.length - 1;
    while (i > 0 && starts[i] > offset) i -= 1;
    return i;
  };
  const quranic = (i: number) =>
    exempt.some((s) => tokens[i].start >= s.start && tokens[i].end <= s.end);
  const around = (from: number, to: number): Around => ({
    prev: folded[from - 1] ?? '',
    prev2: folded[from - 2] ?? '',
    next: folded[to + 1] ?? '',
  });

  const hits: TermHit[] = [];
  const seen = new Set<string>();
  const add = (term: Term, from: number, to: number) => {
    for (let i = from; i <= to; i++) if (quranic(i)) return;
    if (term.unless?.(around(from, to))) return;
    const key = `${term.code}:${from}:${to}`;
    if (seen.has(key)) return;
    seen.add(key);
    hits.push({
      rule: term.rule,
      level: term.level,
      code: term.code,
      term: text.slice(tokens[from].start, tokens[to].end),
      start: tokens[from].start,
      end: tokens[to].end,
    });
  };

  for (const term of TERMS) {
    if (term.word) {
      const word = term.word;
      tokens.forEach((_, i) => {
        const found =
          term.on === 'plain'
            ? word.test(plain[i])
            : stemsOf(folded[i]).some((stem) => word.test(stem));
        if (found) add(term, i, i);
      });
    }
    if (term.phrase)
      for (const m of joined.matchAll(term.phrase))
        add(term, wordAt(m.index), wordAt(m.index + m[0].length - 1));
  }
  // A certain hit on a word makes a doubtful one on the same word noise.
  const certain = hits.filter((h) => h.level === 'block');
  return hits
    .filter(
      (h) =>
        h.level === 'block' ||
        !certain.some((c) => c.start <= h.start && c.end >= h.end),
    )
    .sort((a, b) => a.start - b.start);
}
