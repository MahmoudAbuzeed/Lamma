/**
 * Recognises Quran text quoted inside other text and writes it as the mushaf
 * does, with its tashkil. Pure: the Quran text comes in as a string
 * (`quran-corpus.ts` reads it) and nothing here guesses a vowel: a quote that
 * is not the mushaf's wording is reported, never "fixed".
 */
import { DEFAULT_NORMALIZE, normalize } from '../answer-match/normalize';
import { Token, hasTashkil, stripMarks, tokensOf } from './policy-text';

const KEY_OPTIONS = { ...DEFAULT_NORMALIZE, stripArticle: false };

/** One word as the matcher compares it: letters only, the usual foldings. */
const keyOf = (word: string) => normalize(stripMarks(word), KEY_OPTIONS);

const SUPERSCRIPT_ALEF = /\u0670/;

/**
 * Surah names by number (index 0 is surah 1), each with the other names it is
 * cited by.
 */
const SURAHS: string[][] = [
  ['الفاتحة'],
  ['البقرة'],
  ['آل عمران'],
  ['النساء'],
  ['المائدة'],
  ['الأنعام'],
  ['الأعراف'],
  ['الأنفال'],
  ['التوبة', 'براءة'],
  ['يونس'],
  ['هود'],
  ['يوسف'],
  ['الرعد'],
  ['إبراهيم'],
  ['الحجر'],
  ['النحل'],
  ['الإسراء', 'بني إسرائيل'],
  ['الكهف'],
  ['مريم'],
  ['طه'],
  ['الأنبياء'],
  ['الحج'],
  ['المؤمنون'],
  ['النور'],
  ['الفرقان'],
  ['الشعراء'],
  ['النمل'],
  ['القصص'],
  ['العنكبوت'],
  ['الروم'],
  ['لقمان'],
  ['السجدة'],
  ['الأحزاب'],
  ['سبأ'],
  ['فاطر'],
  ['يس'],
  ['الصافات'],
  ['ص'],
  ['الزمر'],
  ['غافر', 'المؤمن'],
  ['فصلت'],
  ['الشورى'],
  ['الزخرف'],
  ['الدخان'],
  ['الجاثية'],
  ['الأحقاف'],
  ['محمد'],
  ['الفتح'],
  ['الحجرات'],
  ['ق'],
  ['الذاريات'],
  ['الطور'],
  ['النجم'],
  ['القمر'],
  ['الرحمن'],
  ['الواقعة'],
  ['الحديد'],
  ['المجادلة'],
  ['الحشر'],
  ['الممتحنة'],
  ['الصف'],
  ['الجمعة'],
  ['المنافقون'],
  ['التغابن'],
  ['الطلاق'],
  ['التحريم'],
  ['الملك', 'تبارك'],
  ['القلم'],
  ['الحاقة'],
  ['المعارج'],
  ['نوح'],
  ['الجن'],
  ['المزمل'],
  ['المدثر'],
  ['القيامة'],
  ['الإنسان', 'الدهر'],
  ['المرسلات'],
  ['النبأ', 'عم'],
  ['النازعات'],
  ['عبس'],
  ['التكوير'],
  ['الانفطار'],
  ['المطففين'],
  ['الانشقاق'],
  ['البروج'],
  ['الطارق'],
  ['الأعلى'],
  ['الغاشية'],
  ['الفجر'],
  ['البلد'],
  ['الشمس'],
  ['الليل'],
  ['الضحى'],
  ['الشرح', 'الانشراح'],
  ['التين'],
  ['العلق', 'اقرأ'],
  ['القدر'],
  ['البينة'],
  ['الزلزلة', 'الزلزال'],
  ['العاديات'],
  ['القارعة'],
  ['التكاثر'],
  ['العصر'],
  ['الهمزة'],
  ['الفيل'],
  ['قريش'],
  ['الماعون'],
  ['الكوثر'],
  ['الكافرون'],
  ['النصر'],
  ['المسد', 'تبت', 'اللهب'],
  ['الإخلاص'],
  ['الفلق'],
  ['الناس'],
];

const SURAH_BY_KEY = new Map<string, number>();
SURAHS.forEach((names, i) => {
  for (const name of names)
    SURAH_BY_KEY.set(name.split(' ').map(keyOf).join(' '), i + 1);
});

/** The number of the surah a name stands for, or 0. */
export function surahNumber(name: string): number {
  return (
    SURAH_BY_KEY.get(
      tokensOf(name)
        .map((t) => keyOf(t.raw))
        .join(' '),
    ) ?? 0
  );
}

export interface AyahIndex {
  /** Every word of the mushaf in order, vowelled. */
  words: string[];
  /** `keyOf` of each word. */
  keys: string[];
  surah: number[];
  ayah: number[];
  /** Where each key occurs. */
  byWord: Map<string, number[]>;
  /** Where each pair of following keys occurs («k1 k2» → place of k1). */
  byPair: Map<string, number[]>;
  /** Places where a one-word ayah stands. */
  oneWordAyahs: Set<number>;
  ayahs: number;
}

const BASMALA = ['بسم', 'الله', 'الرحمن', 'الرحيم'];

/**
 * The index of a Quran text written one ayah a line as `surah|ayah|text`
 * (Tanzil's "text with aya numbers"); other lines are skipped. The basmala
 * that file puts before the first ayah of a surah is left out: it is ayah 1
 * of al-Fatiha only.
 */
export function buildAyahIndex(corpus: string): AyahIndex {
  const index: AyahIndex = {
    words: [],
    keys: [],
    surah: [],
    ayah: [],
    byWord: new Map(),
    byPair: new Map(),
    oneWordAyahs: new Set(),
    ayahs: 0,
  };
  for (const line of corpus.split('\n')) {
    const m = /^(\d+)\|(\d+)\|(.+)$/.exec(line.trim());
    if (!m) continue;
    const surah = Number(m[1]);
    const ayah = Number(m[2]);
    let words = m[3].split(/\s+/).filter(Boolean);
    if (
      ayah === 1 &&
      surah !== 1 &&
      words.length > BASMALA.length &&
      BASMALA.every((b, i) => keyOf(words[i]) === b)
    )
      words = words.slice(BASMALA.length);
    index.ayahs += 1;
    if (words.length === 1) index.oneWordAyahs.add(index.words.length);
    for (const word of words) {
      index.words.push(word);
      index.keys.push(keyOf(word));
      index.surah.push(surah);
      index.ayah.push(ayah);
    }
  }
  const push = (map: Map<string, number[]>, key: string, at: number) => {
    const list = map.get(key);
    if (list) list.push(at);
    else map.set(key, [at]);
  };
  index.keys.forEach((key, at) => {
    push(index.byWord, key, at);
    if (at + 1 < index.keys.length)
      push(index.byPair, `${key} ${index.keys[at + 1]}`, at);
  });
  return index;
}

/**
 * Spellings a writer uses where the mushaf has another: «داود» for «داوود»,
 * «السموات» for «السماوات», «مئة» for «مائة», and a taa marbuta where the
 * mushaf writes an open taa («امرأة نوح» for «امرأت نوح»).
 */
function alternates(key: string): string[] {
  const out: string[] = [];
  if (key.includes('داود')) out.push(key.replace('داود', 'داوود'));
  if (key.includes('سموات')) out.push(key.replace('سموات', 'سماوات'));
  if (key.endsWith('ميه')) out.push(`${key.slice(0, -3)}مايه`);
  if (key.length > 2 && key.endsWith('ه')) out.push(`${key.slice(0, -1)}ت`);
  return out;
}

/** The keys a written word may stand for in the mushaf. */
function keysOfToken(raw: string): string[] {
  const key = keyOf(raw);
  const out = [key, ...alternates(key)];
  // Pasted from a Uthmani mushaf: the small alef there is a letter here.
  if (SUPERSCRIPT_ALEF.test(raw)) {
    const spelled = keyOf(raw.replace(/\u0670/g, 'ا'));
    if (!out.includes(spelled)) out.push(spelled);
  }
  return out;
}

interface Run {
  length: number;
  /** Every place in the mushaf where the run of that length begins. */
  places: number[];
}

/** The longest run of the mushaf that begins at word `from` of `keys` and ends by word `to`. */
function runAt(
  index: AyahIndex,
  keys: string[][],
  from: number,
  to: number,
): Run {
  if (from + 1 > to) return { length: 0, places: [] };
  const starts = new Set<number>();
  for (const a of keys[from])
    for (const b of keys[from + 1])
      for (const at of index.byPair.get(`${a} ${b}`) ?? []) starts.add(at);
  let best: Run = { length: 0, places: [] };
  for (const at of starts) {
    let length = 2;
    while (
      from + length <= to &&
      at + length < index.keys.length &&
      keys[from + length].includes(index.keys[at + length])
    )
      length += 1;
    if (length > best.length) best = { length, places: [at] };
    else if (length === best.length) best.places.push(at);
  }
  return best;
}

export interface Citation {
  surah: number;
  ayah?: number;
  ayahEnd?: number;
}

/**
 * The surahs (and ayah numbers) a text names: «(الحجر: 9)», «(سورة طه)»,
 * «في سورة طه», «الآية 38 من سورة القصص».
 */
export function citationsOf(text: string): Citation[] {
  const out: Citation[] = [];
  const bare = stripMarks(text);
  // A name alone in brackets is too often a person («محمد (ص)»): it needs
  // the word «سورة» or a number.
  for (const m of bare.matchAll(
    /\(\s*(سورة\s+)?([^()\d:،,]+?)\s*[:،,]?\s*(?:ال[آا]ية\s*|[آا]ية\s*)?(\d{1,3})?(?:\s*[-–]\s*(\d{1,3}))?\s*\)/gu,
  )) {
    const surah = m[1] || m[3] ? surahNumber(m[2]) : 0;
    if (!surah) continue;
    out.push({
      surah,
      ...(m[3] && { ayah: Number(m[3]) }),
      ...(m[4] && { ayahEnd: Number(m[4]) }),
    });
  }
  const tokens = tokensOf(bare);
  const isAyahWord = (k: number) => AYAH_WORD.test(tokens[k]?.raw ?? '');
  const isNumber = (k: number) => /^\d{1,3}$/.test(tokens[k]?.bare ?? '');
  tokens.forEach((token, i) => {
    if (!/^[وبلف]?سور[ةه]$/u.test(token.bare)) return;
    const two = tokens
      .slice(i + 1, i + 3)
      .map((t) => t.raw)
      .join(' ');
    const long = surahNumber(two);
    const surah = long || surahNumber(tokens[i + 1]?.raw ?? '');
    if (!surah) return;
    const after = i + (long ? 3 : 2);
    let ayah: number | undefined;
    // «سورة القصص الآية 38» and «الآية 38 من سورة القصص»
    if (isAyahWord(after) && isNumber(after + 1))
      ayah = Number(tokens[after + 1].bare);
    else if (isNumber(i - 2) && isAyahWord(i - 3))
      ayah = Number(tokens[i - 2].bare);
    out.push({ surah, ...(ayah !== undefined && { ayah }) });
  });
  // «(سورة طه)» is read by both forms.
  const seen = new Set<string>();
  return out.filter((c) => {
    const key = `${c.surah}:${c.ayah ?? ''}:${c.ayahEnd ?? ''}`;
    return !seen.has(key) && seen.add(key);
  });
}

export type AyahProblemCode =
  'ayah_unmatched' | 'ayah_ambiguous' | 'ayah_citation';

export interface AyahSpan {
  /** Where the quoted words sit in the text. */
  start: number;
  end: number;
  /** The same words as the mushaf writes them (what is between them kept). */
  vowelled: string;
  words: number;
  surah: number;
  ayah: number;
}

export interface AyahProblem {
  code: AyahProblemCode;
  start: number;
  end: number;
  detail: string;
}

export interface AyahFinding {
  spans: AyahSpan[];
  problems: AyahProblem[];
}

export interface AyahContext {
  /** The text around this one speaks of the Quran: the question of a choice, a quiz about the Quran. */
  cue?: boolean;
  /** The whole text may be an ayah with no quote marks: a choice, an answer. */
  whole?: boolean;
  /** Another choice of the same question is an ayah, so a short choice may be one too. */
  sibling?: boolean;
}

const QUOTED = /«([^«»]+)»|“([^“”]+)”|"([^"]+)"|﴿([^﴿﴾]+)﴾/gu;
const OPENING = /^[\s:]*[«“"﴿]/u;
const HARD_STOP = /[()[\]{}.؟?!«»"“”﴿﴾\n…]/u;
const SOFT_STOP = /[،؛:;,\-–—]/u;
/**
 * «القرآن», «المصحف», «سورة», «الآية», on the word as typed: the dialect's
 * «إيه» (what) folds to the letters of «آية», and «سور» is also a wall.
 */
const QURAN_WORD =
  /^[وبلف]?(?:ال)?(?:قر[آا]ن|قر[آا]ني[ةه]?|مصحف|سور[ةه])$|^[وبلف]?(?:ال)?[آا]يات$/u;
const AYAH_WORD = /^[وبلف]?(?:ال[آا]ي[ةه]|آي[ةه]|اية)$/u;
const EXALTED = /^(?:تعالى|وتعالى|سبحانه|وجل)$/u;

/** True when the text speaks of the Quran: «الآية», «سورة», «قال تعالى». */
export function hasQuranCue(text: string): boolean {
  return tokensOf(text).some((t) => {
    const typed = stripMarks(t.raw);
    return (
      QURAN_WORD.test(typed) || AYAH_WORD.test(typed) || EXALTED.test(t.bare)
    );
  });
}

/**
 * Where, after word `i`, a quote is announced: the index of the last word of
 * «قال تعالى», «قوله تعالى», «قال الله (تعالى | عز وجل)», «يقول الله»; -1 when
 * word `i` opens none of them.
 */
function sayingEnd(tokens: Token[], i: number): number {
  const at = (k: number) => tokens[k]?.bare ?? '';
  const said = /^[وف]?(?:قال|يقول|قول|قوله|بقوله|لقوله)$/u.test(at(i));
  if (!said) return -1;
  let end = -1;
  if (/^(?:تعالى|سبحانه)$/u.test(at(i + 1))) end = i + 1;
  else if (at(i + 1) === 'الله' || at(i + 1) === 'ربنا') end = i + 1;
  else if (at(i + 1) === 'عز' && at(i + 2) === 'وجل') end = i + 2;
  if (end < 0) return -1;
  // «قال الله تعالى», «قال تعالى», «قال الله عز وجل», «قال سبحانه وتعالى».
  if (/^(?:تعالى|وتعالى|سبحانه)$/u.test(at(end + 1))) end += 1;
  if (at(end + 1) === 'عز' && at(end + 2) === 'وجل') end += 2;
  if (/^وتعالى$/u.test(at(end + 1))) end += 1;
  return end;
}

/**
 * How a text claims a quote:
 * - `announced`: after «قال تعالى:» or «الآية:», with or without quote marks.
 *   It must be the mushaf's wording.
 * - `quoted`: in quote marks, with nothing that says it is the Quran.
 * - `trailing`: straight after «قال تعالى», no colon and no quote marks. The
 *   writer may as well be telling what was said in their own words.
 * - `whole`: the whole text, for a choice or an answer.
 */
type ClaimKind = 'announced' | 'quoted' | 'trailing' | 'whole';

interface Claim {
  /** First and last word of the claimed quote. */
  from: number;
  to: number;
  kind: ClaimKind;
  /** Announced with «قال تعالى»: one word is enough. */
  said: boolean;
}

function wordsBetween(tokens: Token[], start: number, end: number): number[] {
  const out: number[] = [];
  tokens.forEach((t, i) => {
    if (t.start >= start && t.end <= end) out.push(i);
  });
  return out;
}

/** The quotes a text claims, in reading order. */
function claimsOf(text: string, tokens: Token[]): Claim[] {
  const claims: Claim[] = [];
  /** Where a quote announced by a cue begins, by the place of its first character. */
  const announcedAt = new Map<number, boolean>();

  tokens.forEach((token, i) => {
    const end = sayingEnd(tokens, i);
    const said = end >= 0;
    const ayahWord = !said && AYAH_WORD.test(stripMarks(token.raw));
    if (!said && !ayahWord) return;
    let pos = tokens[said ? end : i].end;
    const rest = text.slice(pos);
    const stop = rest.search(HARD_STOP);
    const colon = rest.indexOf(':');
    const reach = stop < 0 ? rest.length : stop;
    // «قال تعالى في سورة طه: …», «الآية 38 من سورة القصص: …»
    const led =
      colon >= 0 &&
      colon < reach &&
      wordsBetween(tokens, pos, pos + colon).length <= 8;
    if (led) pos += colon + 1;
    const after = text.slice(pos);
    if (OPENING.test(after)) {
      const open = pos + after.search(/[«“"﴿]/u);
      announcedAt.set(open, said);
      return;
    }
    // «ماذا قال الله لموسى؟» announces nothing; «قال تعالى إنا أنزلناه» may.
    const exalted = said && EXALTED.test(tokens[end].bare);
    if (!led && !exalted) return;
    const tail = after.search(HARD_STOP);
    const words = wordsBetween(
      tokens,
      pos,
      tail < 0 ? text.length : pos + tail,
    );
    if (words.length)
      claims.push({
        from: words[0],
        to: words[words.length - 1],
        kind: led ? 'announced' : 'trailing',
        said: said && led,
      });
  });

  for (const m of text.matchAll(QUOTED)) {
    const inner = m[1] ?? m[2] ?? m[3] ?? m[4];
    const innerStart = m.index + 1;
    const kind: ClaimKind = announcedAt.has(m.index) ? 'announced' : 'quoted';
    const said = announcedAt.get(m.index) === true;
    // «…» inside a quote joins two parts of an ayah, or two ayahs.
    let offset = 0;
    for (const part of inner.split(/…|\.{2,}/u)) {
      const start = innerStart + offset;
      offset += part.length;
      const gap = /^(?:…|\.{2,})/u.exec(inner.slice(offset));
      offset += gap ? gap[0].length : 0;
      const words = wordsBetween(tokens, start, start + part.length);
      if (words.length)
        claims.push({
          from: words[0],
          to: words[words.length - 1],
          kind,
          said,
        });
    }
  }
  return claims.sort((a, b) => a.from - b.from);
}

/** NFC without tatweel: two vowelled spellings that only order their marks differently are one. */
const canonical = (s: string) => s.replace(/\u0640/g, '').normalize('NFC');

function agrees(
  index: AyahIndex,
  place: number,
  length: number,
  cited: Citation[],
): boolean {
  const first = index.ayah[place];
  const last = index.ayah[place + length - 1];
  return cited.some(
    (c) =>
      c.surah === index.surah[place] &&
      (c.ayah === undefined ||
        (c.ayah <= last && (c.ayahEnd ?? c.ayah) >= first)),
  );
}

/** «الله أكبر» stands in the mushaf only as the end of other sentences, with their vowels. */
const isTakbir = (keys: string[][], from: number, length: number) =>
  length === 2 &&
  keys[from].includes('الله') &&
  keys[from + 1].includes('اكبر');

/**
 * The ayahs quoted in a text, each with the mushaf's vowelled wording, and
 * what could not be settled:
 * - `ayah_unmatched`: announced as Quran, but not the mushaf's words;
 * - `ayah_ambiguous`: the words stand in the mushaf with different vowels and
 *   nothing in the text says which place is meant;
 * - `ayah_citation`: the surah or number given is not where the words stand.
 *
 * What counts as a quote, by how the text claims it (the words must be one
 * unbroken run of the mushaf in every case):
 *
 * | claim       | words at least                         | may stop early      |
 * |-------------|----------------------------------------|---------------------|
 * | `announced` | 2; 1 after «قال تعالى» or for an ayah of one word | at a comma |
 * | `quoted`    | 2 when the text speaks of the Quran, else 3       | no         |
 * | `trailing`  | 3                                      | yes                 |
 * | `whole`     | 4; 3 when the text around speaks of the Quran; 1 beside a choice that is an ayah | no |
 *
 * Words already vowelled exactly as the mushaf vowels them are a quote from
 * two words up, so a text this module vowelled reads the same the next time.
 */
export function findAyahs(
  text: string,
  index: AyahIndex,
  context: AyahContext = {},
): AyahFinding {
  const finding: AyahFinding = { spans: [], problems: [] };
  const tokens = tokensOf(text);
  if (!tokens.length) return finding;
  const keys = tokens.map((t) => keysOfToken(t.raw));
  const cue = context.cue === true || hasQuranCue(text);
  const cited = citationsOf(text);
  const claims = claimsOf(text, tokens);
  if (context.whole && !claims.length)
    claims.push({
      from: 0,
      to: tokens.length - 1,
      kind: 'whole',
      said: false,
    });

  let covered = -1;
  for (const claim of claims) {
    if (claim.from <= covered) continue;
    const size = claim.to - claim.from + 1;
    const start = tokens[claim.from].start;
    const announced = claim.kind === 'announced';
    let run: Run;
    if (size === 1) {
      const places = keys[claim.from].flatMap((k) => index.byWord.get(k) ?? []);
      const alone = places.filter((p) => index.oneWordAyahs.has(p));
      if (claim.said)
        run = {
          length: places.length ? 1 : 0,
          places: alone.length ? alone : places,
        };
      else if (announced) run = { length: alone.length ? 1 : 0, places: alone };
      else if (claim.kind === 'whole' && context.sibling)
        run = {
          length: places.length ? 1 : 0,
          places: alone.length ? alone : places,
        };
      else continue;
    } else {
      run = runAt(index, keys, claim.from, claim.to);
    }
    const length = run.length;
    if (length < size) {
      // The quote may end at a comma, with the writer's own words after it.
      const next = tokens[claim.from + length];
      const between =
        length >= 2 && next
          ? text.slice(tokens[claim.from + length - 1].end, next.start)
          : '';
      const stopsEarly =
        claim.kind === 'trailing'
          ? length >= 3
          : announced && SOFT_STOP.test(between);
      if (!stopsEarly) {
        if (announced && (claim.said || length >= 2))
          finding.problems.push({
            code: 'ayah_unmatched',
            start,
            end: tokens[claim.to].end,
            detail: text.slice(start, tokens[claim.to].end),
          });
        continue;
      }
    }
    if (!length || isTakbir(keys, claim.from, length)) continue;

    const last = claim.from + length - 1;
    const end = tokens[last].end;
    const written = (place: number) =>
      index.words.slice(place, place + length).join(' ');
    const forms = (places: number[]) => new Set(places.map(written)).size;
    const now = canonical(
      tokens
        .slice(claim.from, last + 1)
        .map((t) => t.raw)
        .join(' '),
    );
    const same = hasTashkil(now)
      ? run.places.filter((p) => canonical(written(p)) === now)
      : [];
    if (size > 1) {
      let least: number;
      if (claim.said || same.length) least = 2;
      else if (claim.kind === 'whole')
        least = context.sibling ? 2 : cue ? 3 : 4;
      else if (claim.kind === 'trailing') least = 3;
      else least = announced || cue ? 2 : 3;
      if (length < least) continue;
    }

    let places = run.places;
    if (forms(places) > 1 && cited.length) {
      const where = places.filter((p) => agrees(index, p, length, cited));
      if (where.length) places = where;
    }
    if (forms(places) > 1 && same.length) places = same;
    covered = last;
    if (forms(places) > 1) {
      // A short phrase that is not announced is as likely the writer's own.
      const told =
        announced ||
        claim.kind === 'trailing' ||
        length >= (claim.kind === 'whole' ? 4 : 3);
      if (told)
        finding.problems.push({
          code: 'ayah_ambiguous',
          start,
          end,
          detail: text.slice(start, end),
        });
      continue;
    }
    const place =
      places.find((p) => agrees(index, p, length, cited)) ?? places[0];
    if (cited.length && !places.some((p) => agrees(index, p, length, cited)))
      finding.problems.push({
        code: 'ayah_citation',
        start,
        end,
        detail: `${text.slice(start, end)} (${index.surah[place]}:${index.ayah[place]})`,
      });
    let vowelled = '';
    for (let k = 0; k < length; k++) {
      const token = tokens[claim.from + k];
      if (k > 0)
        vowelled += text.slice(tokens[claim.from + k - 1].end, token.start);
      vowelled += index.words[place + k];
    }
    finding.spans.push({
      start,
      end,
      vowelled,
      words: length,
      surah: index.surah[place],
      ayah: index.ayah[place],
    });
  }
  return finding;
}

/** The text with each ayah span written as the mushaf writes it. */
export function vowelText(text: string, spans: AyahSpan[]): string {
  let out = text;
  for (const span of [...spans].sort((a, b) => b.start - a.start))
    out = out.slice(0, span.start) + span.vowelled + out.slice(span.end);
  return out;
}

/** True when a span is already written as the mushaf writes it. */
export function isVowelled(text: string, span: AyahSpan): boolean {
  return (
    canonical(text.slice(span.start, span.end)) === canonical(span.vowelled)
  );
}
