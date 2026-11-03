/**
 * Emits the golden fixtures into contracts/fixtures (five per format). Content is
 * deterministic; re-run after editing and commit the output together with a
 * contracts VERSION bump.
 */
import { writeFileSync, mkdirSync, readdirSync, unlinkSync } from 'fs';
import { resolve } from 'path';
import type { QuizFormat, Difficulty } from '@prisma/client';
import type {
  Item,
  QuizDocument,
  InputKind,
} from '../../src/quiz/quiz-document';
import {
  FORMAT_INPUTS,
  validateDocumentSemantics,
} from '../../src/quiz/quiz-document';

export interface Fixture {
  id: string;
  title: string;
  description: string;
  lang: 'ar-EG' | 'ar-SA' | 'en';
  format: QuizFormat;
  category: string;
  subcategory?: string;
  tags: string[];
  difficulty: Difficulty;
  status: 'LAB' | 'CURATOR_PICK' | 'EDITOR_PICK' | 'FEATURED';
  doc: QuizDocument;
}

const OUT = resolve(__dirname, '../../contracts/fixtures');

const img = (n: number) => ({
  id: `img${n}`,
  assetId: `fx-img-${String(n).padStart(3, '0')}`,
  kind: 'image' as const,
});
const aud = (n: number) => ({
  id: `aud${n}`,
  assetId: `fx-aud-${String(n).padStart(3, '0')}`,
  kind: 'audio' as const,
});

function settings(
  format: QuizFormat,
  extra: Partial<QuizDocument['settings']> = {},
): QuizDocument['settings'] {
  const inputs = FORMAT_INPUTS[format];
  return { defaultInput: inputs[0], allowedInputs: [...inputs], ...extra };
}

const typed = (
  id: string,
  prompt: string,
  canonical: string,
  aliases: string[] = [],
  more: Partial<Item> = {},
): Item => ({
  id,
  prompt: { kind: 'text', text: prompt },
  input: { kind: 'typed' },
  answer: { canonical, aliases },
  ...more,
});

const mcq = (
  id: string,
  prompt: string,
  options: string[],
  correctIdx: number,
  more: Partial<Item> = {},
): Item => ({
  id,
  prompt: { kind: 'text', text: prompt },
  input: {
    kind: 'mcq',
    options: options.map((t, i) => ({ id: `${id}o${i}`, text: t })),
    correctOptionId: `${id}o${correctIdx}`,
  },
  ...more,
});

const tf = (id: string, prompt: string, correct: boolean): Item => ({
  id,
  prompt: { kind: 'text', text: prompt },
  input: { kind: 'true_false', correct },
});

const slider = (
  id: string,
  prompt: string,
  min: number,
  max: number,
  correctValue: number,
  abs: number,
  more: Partial<Item> = {},
): Item => ({
  id,
  prompt: { kind: 'text', text: prompt },
  input: {
    kind: 'slider',
    range: { min, max, step: 1 },
    correctValue,
    tolerance: { abs },
  },
  ...more,
});

const fixtures: Fixture[] = [];
const add = (f: Omit<Fixture, 'tags'> & { tags?: string[] }) =>
  fixtures.push({ ...f, tags: [...(f.tags ?? []), `fixture:${f.id}`] });

// ─── CLASSIC ──────────────────────────────────────────────────────
add({
  id: 'classic-1',
  title: 'عواصم الدول العربية',
  description: 'اكتب عاصمة كل دولة',
  lang: 'ar-EG',
  format: 'CLASSIC',
  category: 'geography',
  subcategory: 'arab-world',
  difficulty: 'EASY',
  status: 'FEATURED',
  doc: {
    version: 1,
    format: 'CLASSIC',
    settings: settings('CLASSIC', {
      timeLimitSec: 120,
      allowedInputs: ['typed', 'handwriting', 'voice'],
    }),
    columns: [{ key: 'hint', label: 'تلميح' }],
    items: [
      typed('i1', 'مصر', 'القاهرة', ['كايرو'], {
        columns: { hint: 'أم الدنيا' },
        difficulty: 'EASY',
      }),
      typed('i2', 'السعودية', 'الرياض', [], { columns: { hint: 'نجد' } }),
      typed('i3', 'الإمارات', 'أبوظبي', ['ابو ظبي', 'أبو ظبي'], {
        columns: { hint: 'ليست دبي' },
      }),
      typed('i4', 'المغرب', 'الرباط', [], {
        columns: { hint: 'ليست الدار البيضاء' },
        difficulty: 'MEDIUM',
      }),
      typed('i5', 'لبنان', 'بيروت', [], { columns: { hint: 'باريس الشرق' } }),
      typed('i6', 'موريتانيا', 'نواكشوط', ['نواكشط'], {
        columns: { hint: 'غرب أفريقيا' },
        difficulty: 'HARD',
      }),
    ],
  },
});
add({
  id: 'classic-2',
  title: 'Egyptian Premier League champions',
  description: 'Type the champion for each season',
  lang: 'en',
  format: 'CLASSIC',
  category: 'sports',
  subcategory: 'egyptian-league',
  difficulty: 'MEDIUM',
  status: 'EDITOR_PICK',
  doc: {
    version: 1,
    format: 'CLASSIC',
    settings: settings('CLASSIC', {
      timeLimitSec: 90,
      allowedInputs: ['typed', 'handwriting', 'voice'],
      typedMatching: { fuzzy: true },
    }),
    items: [
      typed('s1', '2022-23', 'Al Ahly', ['Ahly', 'El Ahly', 'Al-Ahly']),
      typed('s2', '2020-21', 'Zamalek', ['El Zamalek', 'Al Zamalek']),
      typed('s3', '2015-16', 'Al Ahly', ['Ahly', 'El Ahly']),
      typed('s4', '2002-03', 'Zamalek', ['El Zamalek']),
      typed('s5', '2017-18 top scorer (bonus)', 'Ahmed Ali', ['Ahmed Aly'], {
        extra: true,
        difficulty: 'HARD',
      }),
    ],
  },
});
add({
  id: 'classic-3',
  title: 'إفيهات السينما المصرية',
  description: 'المضيف يقرأ الإفيه، اكتب اسم الفيلم',
  lang: 'ar-EG',
  format: 'CLASSIC',
  category: 'movies',
  subcategory: 'quotes',
  difficulty: 'MEDIUM',
  status: 'FEATURED',
  doc: {
    version: 1,
    format: 'CLASSIC',
    settings: settings('CLASSIC', {
      timeLimitSec: 150,
      allowedInputs: ['typed', 'voice', 'mcq'],
    }),
    items: [
      {
        id: 'q1',
        prompt: {
          kind: 'tts',
          text: 'يا باشا احنا بنحب نقعد في الظل',
          ttsVoice: 'ar-EG-ShakirNeural',
        },
        input: { kind: 'typed' },
        answer: { canonical: 'الناظر', aliases: ['فيلم الناظر'] },
      },
      {
        id: 'q2',
        prompt: { kind: 'tts', text: 'أنا مش عارف أنا داخل ليه' },
        input: { kind: 'voice' },
        answer: { canonical: 'اللمبي', aliases: ['فيلم اللمبي'] },
      },
      mcq(
        'q3',
        'من أي فيلم: "عايز أعيش الحياة"؟',
        ['عسل أسود', 'الحريف', 'الكيت كات', 'إرهاب وكباب'],
        1,
      ),
      {
        id: 'q4',
        prompt: { kind: 'tts', text: 'ما تحسبهاش يا عم الحاج' },
        input: { kind: 'typed' },
        answer: { canonical: 'الكيف', aliases: [] },
        difficulty: 'HARD',
      },
    ],
  },
});
add({
  id: 'classic-4',
  title: 'Guess the release year',
  description: 'Slide to the year; close answers earn partial credit',
  lang: 'en',
  format: 'CLASSIC',
  category: 'movies',
  subcategory: 'hollywood',
  difficulty: 'MEDIUM',
  status: 'LAB',
  doc: {
    version: 1,
    format: 'CLASSIC',
    settings: settings('CLASSIC', {
      timeLimitSec: 90,
      allowedInputs: ['slider', 'typed'],
    }),
    items: [
      slider('y1', 'Titanic', 1980, 2020, 1997, 2),
      slider('y2', 'The Matrix', 1980, 2020, 1999, 2),
      slider('y3', 'Inception', 1980, 2020, 2010, 1, { difficulty: 'EASY' }),
      typed('y4', 'Which studio released Toy Story?', 'Pixar', [
        'Pixar Animation Studios',
        'Disney Pixar',
      ]),
      slider('y5', 'Parasite (Korean)', 1980, 2025, 2019, 1, {
        difficulty: 'HARD',
      }),
    ],
  },
});
add({
  id: 'classic-5',
  title: 'اسمع واعرف',
  description: 'مقاطع صوتية قصيرة: اعرف الفيلم أو الأغنية',
  lang: 'ar-SA',
  format: 'CLASSIC',
  category: 'music',
  subcategory: 'khaleeji',
  difficulty: 'HARD',
  status: 'CURATOR_PICK',
  doc: {
    version: 1,
    format: 'CLASSIC',
    settings: settings('CLASSIC', {
      timeLimitSec: 120,
      allowedInputs: ['typed', 'handwriting', 'emoji'],
    }),
    media: [aud(1), aud(2), aud(3)],
    items: [
      {
        id: 'a1',
        prompt: { kind: 'audio', mediaId: 'aud1', durationMs: 8000 },
        input: { kind: 'typed' },
        answer: { canonical: 'محمد عبده', aliases: ['فنان العرب'] },
      },
      {
        id: 'a2',
        prompt: { kind: 'audio', mediaId: 'aud2', durationMs: 8000 },
        input: { kind: 'handwriting' },
        answer: { canonical: 'طلال مداح', aliases: [] },
      },
      {
        id: 'a3',
        prompt: { kind: 'audio', mediaId: 'aud3', durationMs: 6000 },
        input: {
          kind: 'emoji',
          emojiOptions: ['🎸', '🥁', '🎻', '🎹'],
          correctEmoji: '🎹',
        },
      },
    ],
  },
});

// ─── MULTIPLE_CHOICE ──────────────────────────────────────────────
add({
  id: 'mcq-1',
  title: 'ثقافة عامة سريعة',
  description: 'خمس أسئلة اختيار من متعدد',
  lang: 'ar-EG',
  format: 'MULTIPLE_CHOICE',
  category: 'miscellaneous',
  subcategory: 'general-knowledge',
  difficulty: 'EASY',
  status: 'FEATURED',
  doc: {
    version: 1,
    format: 'MULTIPLE_CHOICE',
    settings: settings('MULTIPLE_CHOICE', {
      allowedInputs: ['mcq', 'true_false'],
    }),
    items: [
      mcq(
        'm1',
        'أطول نهر في العالم؟',
        ['الأمازون', 'النيل', 'الدانوب', 'المسيسيبي'],
        1,
      ),
      mcq(
        'm2',
        'كم عدد لاعبي فريق كرة القدم داخل الملعب؟',
        ['9', '10', '11', '12'],
        2,
      ),
      mcq('m3', 'عاصمة اليابان؟', ['كيوتو', 'أوساكا', 'طوكيو'], 2),
      tf('m4', 'الشمس كوكب.', false),
      mcq(
        'm5',
        'من ألّف "الأيام"؟',
        ['نجيب محفوظ', 'طه حسين', 'توفيق الحكيم', 'العقاد'],
        1,
        { difficulty: 'MEDIUM' },
      ),
    ],
  },
});
add({
  id: 'mcq-2',
  title: 'Flags of the world',
  description: 'Pick the country for each flag',
  lang: 'en',
  format: 'MULTIPLE_CHOICE',
  category: 'geography',
  subcategory: 'flags',
  difficulty: 'EASY',
  status: 'EDITOR_PICK',
  doc: {
    version: 1,
    format: 'MULTIPLE_CHOICE',
    settings: settings('MULTIPLE_CHOICE', { allowedInputs: ['mcq'] }),
    media: [img(1), img(2), img(3), img(4), img(5)],
    items: [
      {
        id: 'f1',
        prompt: { kind: 'image', mediaId: 'img1' },
        input: {
          kind: 'mcq',
          options: [
            { id: 'f1a', text: 'Egypt' },
            { id: 'f1b', text: 'Iraq' },
            { id: 'f1c', text: 'Syria' },
          ],
          correctOptionId: 'f1a',
        },
      },
      {
        id: 'f2',
        prompt: { kind: 'image', mediaId: 'img2' },
        input: {
          kind: 'mcq',
          options: [
            { id: 'f2a', text: 'Qatar' },
            { id: 'f2b', text: 'Bahrain' },
          ],
          correctOptionId: 'f2b',
        },
      },
      {
        id: 'f3',
        prompt: { kind: 'text', text: 'Which flag is Jordan?' },
        input: {
          kind: 'mcq',
          options: [
            { id: 'f3a', mediaId: 'img3' },
            { id: 'f3b', mediaId: 'img4' },
            { id: 'f3c', mediaId: 'img5' },
          ],
          correctOptionId: 'f3b',
        },
      },
    ],
  },
});
add({
  id: 'mcq-3',
  title: 'صح ولا غلط؟',
  description: 'اسحب يمين لصح وشمال لغلط',
  lang: 'ar-EG',
  format: 'MULTIPLE_CHOICE',
  category: 'science',
  subcategory: 'space',
  difficulty: 'EASY',
  status: 'LAB',
  doc: {
    version: 1,
    format: 'MULTIPLE_CHOICE',
    settings: settings('MULTIPLE_CHOICE', {
      defaultInput: 'true_false',
      allowedInputs: ['true_false'],
    }),
    items: [
      tf('t1', 'المريخ أقرب للشمس من الأرض.', false),
      tf('t2', 'القمر يدور حول الأرض.', true),
      tf('t3', 'المشتري أكبر كواكب المجموعة الشمسية.', true),
      tf('t4', 'الزهرة لها حلقات.', false),
    ],
  },
});
add({
  id: 'mcq-4',
  title: 'Whose voice is this?',
  description: 'Listen and pick the actor',
  lang: 'en',
  format: 'MULTIPLE_CHOICE',
  category: 'movies',
  subcategory: 'hollywood',
  difficulty: 'MEDIUM',
  status: 'CURATOR_PICK',
  doc: {
    version: 1,
    format: 'MULTIPLE_CHOICE',
    settings: settings('MULTIPLE_CHOICE', { allowedInputs: ['mcq', 'voice'] }),
    media: [aud(4), aud(5), img(6), img(7)],
    items: [
      {
        id: 'v1',
        prompt: { kind: 'audio', mediaId: 'aud4', durationMs: 7000 },
        input: {
          kind: 'mcq',
          options: [
            { id: 'v1a', mediaId: 'img6' },
            { id: 'v1b', mediaId: 'img7' },
          ],
          correctOptionId: 'v1a',
        },
      },
      {
        id: 'v2',
        prompt: { kind: 'audio', mediaId: 'aud5', durationMs: 7000 },
        input: { kind: 'voice' },
        answer: { canonical: 'Morgan Freeman', aliases: ['Freeman'] },
      },
      mcq(
        'v3',
        'Who voiced Darth Vader?',
        ['James Earl Jones', 'David Prowse', 'Hayden Christensen'],
        0,
      ),
    ],
  },
});
add({
  id: 'mcq-5',
  title: 'فوازير الإيموجي',
  description: 'خمن من الإيموجي',
  lang: 'ar-SA',
  format: 'MULTIPLE_CHOICE',
  category: 'just-for-fun',
  subcategory: 'emoji',
  difficulty: 'MEDIUM',
  status: 'FEATURED',
  doc: {
    version: 1,
    format: 'MULTIPLE_CHOICE',
    settings: settings('MULTIPLE_CHOICE', {
      allowedInputs: ['mcq', 'emoji', 'slider'],
    }),
    items: [
      {
        id: 'e1',
        prompt: { kind: 'emoji', text: '🦁👑' },
        input: {
          kind: 'mcq',
          options: [
            { id: 'e1a', text: 'الأسد الملك' },
            { id: 'e1b', text: 'الكتاب الأدغال' },
            { id: 'e1c', text: 'مدغشقر' },
          ],
          correctOptionId: 'e1a',
        },
      },
      {
        id: 'e2',
        prompt: { kind: 'text', text: 'أي إيموجي يمثل الكويت؟' },
        input: {
          kind: 'emoji',
          emojiOptions: ['🇰🇼', '🇶🇦', '🇧🇭', '🇴🇲'],
          correctEmoji: '🇰🇼',
        },
      },
      {
        id: 'e3',
        prompt: { kind: 'emoji', text: '🚢🧊💔' },
        input: {
          kind: 'mcq',
          options: [
            { id: 'e3a', text: 'تايتانيك' },
            { id: 'e3b', text: 'فروزن' },
          ],
          correctOptionId: 'e3a',
        },
      },
      slider('e4', 'كم عدد الدول العربية؟', 10, 30, 22, 1),
    ],
  },
});

// ─── CLICKABLE ────────────────────────────────────────────────────
function clickable(
  id: string,
  title: string,
  lang: Fixture['lang'],
  category: string,
  subcategory: string,
  answers: string[],
  decoys: string[],
  status: Fixture['status'],
  difficulty: Difficulty = 'MEDIUM',
) {
  const pool = [
    ...answers.map((t, i) => ({ id: `p${i}`, text: t })),
    ...decoys.map((t, i) => ({ id: `d${i}`, text: t })),
  ];
  add({
    id,
    title,
    description: title,
    lang,
    format: 'CLICKABLE',
    category,
    subcategory,
    difficulty,
    status,
    doc: {
      version: 1,
      format: 'CLICKABLE',
      settings: settings('CLICKABLE', {
        timeLimitSec: 60 + answers.length * 5,
        shuffleOptions: true,
      }),
      pool,
      items: answers.map((t, i) => ({
        id: `c${i}`,
        prompt: { kind: 'text', text: t },
        input: { kind: 'tap_region' },
        poolOptionId: `p${i}`,
      })),
    },
  });
}
clickable(
  'clickable-1',
  'اختر الدول الأفريقية',
  'ar-EG',
  'geography',
  'world',
  ['مصر', 'نيجيريا', 'كينيا', 'المغرب', 'غانا'],
  ['البرازيل', 'الهند', 'إسبانيا'],
  'FEATURED',
  'EASY',
);
clickable(
  'clickable-2',
  'Primes under 30',
  'en',
  'science',
  'physics-chemistry',
  ['2', '3', '5', '7', '11', '13', '17', '19', '23', '29'],
  ['9', '15', '21', '25', '27'],
  'LAB',
);
clickable(
  'clickable-3',
  'أندية الدوري المصري',
  'ar-EG',
  'sports',
  'egyptian-league',
  ['الأهلي', 'الزمالك', 'بيراميدز', 'المصري', 'الإسماعيلي'],
  ['الهلال', 'النصر', 'الوداد'],
  'EDITOR_PICK',
  'EASY',
);
clickable(
  'clickable-4',
  'Marvel heroes only',
  'en',
  'movies',
  'hollywood',
  ['Iron Man', 'Thor', 'Hulk', 'Black Widow'],
  ['Batman', 'Superman', 'Wonder Woman', 'Aquaman'],
  'CURATOR_PICK',
);
clickable(
  'clickable-5',
  'بينجو المدن العربية',
  'ar-SA',
  'geography',
  'arab-world',
  [
    'الرياض',
    'جدة',
    'القاهرة',
    'الإسكندرية',
    'دبي',
    'أبوظبي',
    'الدوحة',
    'المنامة',
    'مسقط',
    'الكويت',
    'عمان',
    'بيروت',
    'دمشق',
    'بغداد',
    'الخرطوم',
    'طرابلس',
    'تونس',
    'الجزائر',
    'الرباط',
    'نواكشوط',
    'صنعاء',
    'الدار البيضاء',
    'أسوان',
    'الطائف',
    'مكة',
  ],
  [],
  'FEATURED',
  'EASY',
);

// ─── PICTURE_CLICK ────────────────────────────────────────────────
function pictureClick(
  id: string,
  title: string,
  lang: Fixture['lang'],
  category: string,
  subcategory: string,
  imgN: number,
  targets: Array<[string, string]>,
  status: Fixture['status'],
) {
  add({
    id,
    title,
    description: title,
    lang,
    format: 'PICTURE_CLICK',
    category,
    subcategory,
    difficulty: 'MEDIUM',
    status,
    doc: {
      version: 1,
      format: 'PICTURE_CLICK',
      settings: settings('PICTURE_CLICK', { timeLimitSec: 90 }),
      media: [img(imgN)],
      image: { mediaId: `img${imgN}`, width: 1200, height: 800 },
      regions: targets.map(([rid], i) => ({
        id: rid,
        shape: {
          type: 'rect',
          x: 50 + i * 200,
          y: 100 + (i % 2) * 300,
          w: 160,
          h: 160,
        },
        label: rid,
      })),
      items: targets.map(([rid, prompt], i) => ({
        id: `t${i}`,
        prompt: { kind: 'text', text: prompt },
        input: { kind: 'tap_region' },
        regionId: rid,
      })),
    },
  });
}
pictureClick(
  'pictureclick-1',
  'فين الأهرامات؟ معالم القاهرة',
  'ar-EG',
  'geography',
  'egypt',
  8,
  [
    ['r-pyramids', 'الأهرامات'],
    ['r-tower', 'برج القاهرة'],
    ['r-citadel', 'القلعة'],
    ['r-nile', 'النيل'],
  ],
  'FEATURED',
);
pictureClick(
  'pictureclick-2',
  'Parts of a football pitch',
  'en',
  'sports',
  'football-world',
  9,
  [
    ['r-penalty', 'Penalty spot'],
    ['r-corner', 'Corner arc'],
    ['r-centre', 'Centre circle'],
  ],
  'LAB',
);
pictureClick(
  'pictureclick-3',
  'أعضاء الجسم',
  'ar-SA',
  'science',
  'biology',
  10,
  [
    ['r-heart', 'القلب'],
    ['r-liver', 'الكبد'],
    ['r-lungs', 'الرئتان'],
    ['r-stomach', 'المعدة'],
    ['r-kidney', 'الكلية'],
  ],
  'CURATOR_PICK',
);
pictureClick(
  'pictureclick-4',
  'Tap the actors in the poster',
  'en',
  'movies',
  'hollywood',
  11,
  [
    ['r-a', 'Leonardo DiCaprio'],
    ['r-b', 'Kate Winslet'],
  ],
  'EDITOR_PICK',
);
pictureClick(
  'pictureclick-5',
  'شعارات الأندية',
  'ar-EG',
  'sports',
  'egyptian-league',
  12,
  [
    ['r-ahly', 'الأهلي'],
    ['r-zamalek', 'الزمالك'],
    ['r-pyramids', 'بيراميدز'],
    ['r-masry', 'المصري'],
  ],
  'LAB',
);

// ─── MAP ──────────────────────────────────────────────────────────
function mapQuiz(
  id: string,
  title: string,
  lang: Fixture['lang'],
  subcategory: string,
  mapAssetId: string,
  regions: Array<[string, string]>,
  status: Fixture['status'],
  extraPointItems: Array<[string, string, number, number]> = [],
) {
  add({
    id,
    title,
    description: title,
    lang,
    format: 'MAP',
    category: 'geography',
    subcategory,
    difficulty: 'MEDIUM',
    status,
    doc: {
      version: 1,
      format: 'MAP',
      settings: settings('MAP', {
        timeLimitSec: 120,
        allowedInputs: extraPointItems.length
          ? ['tap_region', 'point_map']
          : ['tap_region'],
      }),
      mapAssetId,
      regions: regions.map(([svgId, label]) => ({ id: svgId, svgId, label })),
      items: [
        ...regions.map(([svgId, label], i) => ({
          id: `m${i}`,
          prompt: { kind: 'text' as const, text: label },
          input: { kind: 'tap_region' as const },
          regionId: svgId,
        })),
        ...extraPointItems.map(([pid, label, lat, lng]) => ({
          id: pid,
          prompt: { kind: 'text' as const, text: label },
          input: {
            kind: 'point_map' as const,
            correctPoint: { lat, lng },
            tolerance: { km: 150 },
          },
          difficulty: 'HARD' as const,
        })),
      ],
    },
  });
}
mapQuiz(
  'map-1',
  'الدول العربية على الخريطة',
  'ar-EG',
  'arab-world',
  'map-arab-world',
  [
    ['EG', 'مصر'],
    ['SA', 'السعودية'],
    ['MA', 'المغرب'],
    ['IQ', 'العراق'],
    ['YE', 'اليمن'],
    ['TN', 'تونس'],
  ],
  'FEATURED',
);
mapQuiz(
  'map-2',
  'محافظات مصر',
  'ar-EG',
  'egypt',
  'map-egypt-governorates',
  [
    ['EG-C', 'القاهرة'],
    ['EG-ALX', 'الإسكندرية'],
    ['EG-ASN', 'أسوان'],
    ['EG-MN', 'المنيا'],
    ['EG-SIN', 'شمال سيناء'],
  ],
  'EDITOR_PICK',
);
mapQuiz(
  'map-3',
  'مناطق السعودية',
  'ar-SA',
  'gulf',
  'map-saudi-regions',
  [
    ['SA-01', 'الرياض'],
    ['SA-02', 'مكة المكرمة'],
    ['SA-04', 'الشرقية'],
    ['SA-03', 'المدينة المنورة'],
  ],
  'LAB',
);
mapQuiz(
  'map-4',
  'Countries of Africa',
  'en',
  'world',
  'map-africa',
  [
    ['NG', 'Nigeria'],
    ['ZA', 'South Africa'],
    ['KE', 'Kenya'],
    ['ET', 'Ethiopia'],
    ['DZ', 'Algeria'],
  ],
  'CURATOR_PICK',
);
mapQuiz(
  'map-5',
  'Where in the world?',
  'en',
  'world',
  'map-world',
  [
    ['FR', 'France'],
    ['BR', 'Brazil'],
  ],
  'FEATURED',
  [
    ['p-cairo', 'Drop a pin on Cairo', 30.0444, 31.2357],
    ['p-tokyo', 'Drop a pin on Tokyo', 35.6762, 139.6503],
  ],
);

// ─── GRID ─────────────────────────────────────────────────────────
function gridQuiz(
  id: string,
  title: string,
  lang: Fixture['lang'],
  category: string,
  subcategory: string,
  words: Array<{
    id: string;
    word: string;
    row: number;
    col: number;
    dir: 'across' | 'down';
    clue: string;
  }>,
  rows: number,
  cols: number,
  status: Fixture['status'],
) {
  const cells = new Map<
    string,
    { row: number; col: number; answer: string; number?: number }
  >();
  const clues: {
    across: Array<{ number: number; text: string; itemId: string }>;
    down: Array<{ number: number; text: string; itemId: string }>;
  } = { across: [], down: [] };
  const items: Item[] = [];
  words.forEach((w, n) => {
    const gridCells: Array<[number, number]> = [];
    [...w.word].forEach((ch, i) => {
      const r = w.dir === 'across' ? w.row : w.row + i;
      const c = w.dir === 'across' ? w.col + i : w.col;
      const key = `${r},${c}`;
      const existing = cells.get(key);
      cells.set(key, {
        row: r,
        col: c,
        answer: ch,
        number: i === 0 ? n + 1 : existing?.number,
      });
      gridCells.push([r, c]);
    });
    clues[w.dir].push({ number: n + 1, text: w.clue, itemId: w.id });
    items.push({
      id: w.id,
      prompt: { kind: 'text', text: w.clue },
      input: { kind: 'typed' },
      answer: { canonical: w.word },
      gridCells,
    });
  });
  const allCells: Array<{
    row: number;
    col: number;
    block?: boolean;
    answer?: string;
    number?: number;
  }> = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const cell = cells.get(`${r},${c}`);
      allCells.push(
        cell
          ? {
              row: r,
              col: c,
              answer: cell.answer,
              ...(cell.number && { number: cell.number }),
            }
          : { row: r, col: c, block: true },
      );
    }
  add({
    id,
    title,
    description: title,
    lang,
    format: 'GRID',
    category,
    subcategory,
    difficulty: 'MEDIUM',
    status,
    doc: {
      version: 1,
      format: 'GRID',
      settings: settings('GRID', { timeLimitSec: 240 }),
      grid: { rows, cols, cells: allCells, clues },
      items,
    },
  });
}
gridQuiz(
  'grid-1',
  'Mini crossword: capitals',
  'en',
  'geography',
  'capitals',
  [
    {
      id: 'w1',
      word: 'ROME',
      row: 0,
      col: 0,
      dir: 'across',
      clue: 'Capital of Italy',
    },
    {
      id: 'w2',
      word: 'OSLO',
      row: 0,
      col: 1,
      dir: 'down',
      clue: 'Capital of Norway',
    },
    {
      id: 'w3',
      word: 'LIMA',
      row: 2,
      col: 1,
      dir: 'across',
      clue: 'Capital of Peru',
    },
  ],
  4,
  5,
  'FEATURED',
);
gridQuiz(
  'grid-2',
  'كلمات متقاطعة: حيوانات',
  'ar-EG',
  'science',
  'biology',
  [
    {
      id: 'a1',
      word: 'اسد',
      row: 0,
      col: 0,
      dir: 'across',
      clue: 'ملك الغابة',
    },
    { id: 'a2', word: 'ارنب', row: 0, col: 0, dir: 'down', clue: 'يحب الجزر' },
    {
      id: 'a3',
      word: 'بطة',
      row: 3,
      col: 0,
      dir: 'across',
      clue: 'تسبح وتطير',
    },
  ],
  4,
  4,
  'LAB',
);
gridQuiz(
  'grid-3',
  'Number grid: 3x3 magic',
  'en',
  'science',
  'physics-chemistry',
  [
    {
      id: 'n1',
      word: '276',
      row: 0,
      col: 0,
      dir: 'across',
      clue: 'Top row of the Lo Shu square',
    },
    {
      id: 'n2',
      word: '951',
      row: 1,
      col: 0,
      dir: 'across',
      clue: 'Middle row',
    },
    {
      id: 'n3',
      word: '438',
      row: 2,
      col: 0,
      dir: 'across',
      clue: 'Bottom row',
    },
  ],
  3,
  3,
  'CURATOR_PICK',
);
gridQuiz(
  'grid-4',
  'Crossword: football',
  'en',
  'sports',
  'football-world',
  [
    {
      id: 'f1',
      word: 'GOAL',
      row: 0,
      col: 0,
      dir: 'across',
      clue: 'What strikers want',
    },
    {
      id: 'f2',
      word: 'GLOVE',
      row: 0,
      col: 0,
      dir: 'down',
      clue: 'Keeper wears one',
    },
    {
      id: 'f3',
      word: 'VAR',
      row: 3,
      col: 0,
      dir: 'across',
      clue: 'Video referee',
    },
  ],
  5,
  5,
  'EDITOR_PICK',
);
gridQuiz(
  'grid-5',
  'كلمات متقاطعة: مصر',
  'ar-EG',
  'geography',
  'egypt',
  [
    {
      id: 'e1',
      word: 'نيل',
      row: 0,
      col: 0,
      dir: 'across',
      clue: 'النهر الخالد',
    },
    { id: 'e2', word: 'نوبة', row: 0, col: 0, dir: 'down', clue: 'أهل الجنوب' },
    {
      id: 'e3',
      word: 'هرم',
      row: 2,
      col: 1,
      dir: 'across',
      clue: 'عجيبة الدنيا',
    },
  ],
  4,
  4,
  'FEATURED',
);

// ─── ORDER_UP ─────────────────────────────────────────────────────
function orderUp(
  id: string,
  title: string,
  lang: Fixture['lang'],
  category: string,
  subcategory: string,
  ordered: string[],
  status: Fixture['status'],
) {
  add({
    id,
    title,
    description: title,
    lang,
    format: 'ORDER_UP',
    category,
    subcategory,
    difficulty: 'MEDIUM',
    status,
    doc: {
      version: 1,
      format: 'ORDER_UP',
      settings: settings('ORDER_UP', { timeLimitSec: 90, shuffleItems: true }),
      items: ordered.map((t, i) => ({
        id: `o${i}`,
        prompt: { kind: 'text', text: t },
        input: { kind: 'drag_order' },
        orderIndex: i,
      })),
    },
  });
}
orderUp(
  'orderup-1',
  'رتب رؤساء مصر',
  'ar-EG',
  'history',
  'modern-arab',
  [
    'محمد نجيب',
    'جمال عبد الناصر',
    'أنور السادات',
    'حسني مبارك',
    'محمد مرسي',
    'عبد الفتاح السيسي',
  ],
  'FEATURED',
);
orderUp(
  'orderup-2',
  'Planets from the Sun',
  'en',
  'science',
  'space',
  [
    'Mercury',
    'Venus',
    'Earth',
    'Mars',
    'Jupiter',
    'Saturn',
    'Uranus',
    'Neptune',
  ],
  'EDITOR_PICK',
);
orderUp(
  'orderup-3',
  'Star Wars films by release',
  'en',
  'movies',
  'hollywood',
  [
    'A New Hope',
    'The Empire Strikes Back',
    'Return of the Jedi',
    'The Phantom Menace',
    'The Force Awakens',
  ],
  'LAB',
);
orderUp(
  'orderup-4',
  'رتب الصلوات',
  'ar-SA',
  'religion',
  'general-religion',
  ['الفجر', 'الظهر', 'العصر', 'المغرب', 'العشاء'],
  'FEATURED',
);
orderUp(
  'orderup-5',
  'الدول العربية بعدد السكان (الأكبر أولاً)',
  'ar-EG',
  'geography',
  'arab-world',
  ['مصر', 'السودان', 'الجزائر', 'العراق', 'المغرب', 'السعودية'],
  'CURATOR_PICK',
);

// ─── SORTABLE ─────────────────────────────────────────────────────
function sortable(
  id: string,
  title: string,
  lang: Fixture['lang'],
  category: string,
  subcategory: string,
  buckets: Record<string, string[]>,
  status: Fixture['status'],
) {
  const bucketIds = Object.keys(buckets);
  const items: Item[] = [];
  bucketIds.forEach((b, bi) =>
    buckets[b].forEach((t, i) =>
      items.push({
        id: `s${bi}_${i}`,
        prompt: { kind: 'text', text: t },
        input: { kind: 'drag_bucket' },
        bucketId: `b${bi}`,
      }),
    ),
  );
  add({
    id,
    title,
    description: title,
    lang,
    format: 'SORTABLE',
    category,
    subcategory,
    difficulty: 'MEDIUM',
    status,
    doc: {
      version: 1,
      format: 'SORTABLE',
      settings: settings('SORTABLE', { timeLimitSec: 90, shuffleItems: true }),
      buckets: bucketIds.map((b, bi) => ({ id: `b${bi}`, text: b })),
      items,
    },
  });
}
sortable(
  'sortable-1',
  'مصري ولا سعودي؟ الأندية',
  'ar-EG',
  'sports',
  'saudi-league',
  {
    'أندية مصرية': ['الأهلي', 'الزمالك', 'المصري'],
    'أندية سعودية': ['الهلال', 'النصر', 'الاتحاد'],
  },
  'FEATURED',
);
sortable(
  'sortable-2',
  'Fruit or vegetable?',
  'en',
  'food',
  'world-cuisine',
  {
    Fruit: ['Tomato', 'Avocado', 'Mango'],
    Vegetable: ['Carrot', 'Spinach', 'Onion'],
  },
  'LAB',
);
sortable(
  'sortable-3',
  'ثدييات وطيور وزواحف',
  'ar-SA',
  'science',
  'biology',
  {
    ثدييات: ['الجمل', 'الحوت'],
    طيور: ['الصقر', 'النعامة'],
    زواحف: ['الضب', 'التمساح'],
  },
  'EDITOR_PICK',
);
sortable(
  'sortable-4',
  'Decade of the hit',
  'en',
  'music',
  'western',
  {
    '1980s': ['Billie Jean', 'Like a Virgin'],
    '1990s': ['Wonderwall', 'Smells Like Teen Spirit'],
    '2000s': ['Hey Ya', 'Crazy in Love'],
  },
  'CURATOR_PICK',
);
sortable(
  'sortable-5',
  'عواصم حسب القارة',
  'ar-EG',
  'geography',
  'capitals',
  {
    أفريقيا: ['نيروبي', 'أكرا'],
    آسيا: ['بانكوك', 'سيول'],
    أوروبا: ['لشبونة', 'وارسو'],
  },
  'FEATURED',
);

// ─── SLIDESHOW ────────────────────────────────────────────────────
function slideshow(
  id: string,
  title: string,
  lang: Fixture['lang'],
  category: string,
  subcategory: string,
  imgStart: number,
  slides: Array<{
    prompt: string;
    input: InputKind;
    answer?: string;
    aliases?: string[];
    options?: string[];
    correct?: number;
  }>,
  status: Fixture['status'],
) {
  add({
    id,
    title,
    description: title,
    lang,
    format: 'SLIDESHOW',
    category,
    subcategory,
    difficulty: 'MEDIUM',
    status,
    doc: {
      version: 1,
      format: 'SLIDESHOW',
      settings: settings('SLIDESHOW', {
        timeLimitSec: 120,
        allowedInputs: ['typed', 'voice', 'mcq', 'handwriting'],
      }),
      media: slides.map((_, i) => img(imgStart + i)),
      items: slides.map((s, i) => {
        const base: Item = {
          id: `sl${i}`,
          prompt: {
            kind: 'image',
            mediaId: `img${imgStart + i}`,
            text: s.prompt,
          },
          input: { kind: s.input },
          mediaId: `img${imgStart + i}`,
        };
        if (s.input === 'mcq')
          base.input = {
            kind: 'mcq',
            options: (s.options ?? []).map((t, k) => ({
              id: `sl${i}o${k}`,
              text: t,
            })),
            correctOptionId: `sl${i}o${s.correct ?? 0}`,
          };
        else
          base.answer = { canonical: s.answer ?? '', aliases: s.aliases ?? [] };
        return base;
      }),
    },
  });
}
slideshow(
  'slideshow-1',
  'اعرف الفيلم من الكادر',
  'ar-EG',
  'movies',
  'egyptian-cinema',
  20,
  [
    {
      prompt: 'ما اسم الفيلم؟',
      input: 'typed',
      answer: 'الكيت كات',
      aliases: ['كيت كات'],
    },
    {
      prompt: 'ما اسم الفيلم؟',
      input: 'typed',
      answer: 'إبراهيم الأبيض',
      aliases: ['ابراهيم الابيض'],
    },
    {
      prompt: 'ما اسم الفيلم؟',
      input: 'mcq',
      options: ['عسل أسود', 'الفيل الأزرق', 'الجزيرة'],
      correct: 1,
    },
  ],
  'FEATURED',
);
slideshow(
  'slideshow-2',
  'Logos',
  'en',
  'miscellaneous',
  'business',
  23,
  [
    {
      prompt: 'Which brand?',
      input: 'typed',
      answer: 'Apple',
      aliases: ['Apple Inc'],
    },
    { prompt: 'Which brand?', input: 'typed', answer: 'Nike' },
    { prompt: 'Which brand?', input: 'voice', answer: 'Toyota' },
  ],
  'LAB',
);
slideshow(
  'slideshow-3',
  'أعلام بالكتابة',
  'ar-SA',
  'geography',
  'flags',
  26,
  [
    { prompt: 'أي دولة؟', input: 'handwriting', answer: 'قطر' },
    {
      prompt: 'أي دولة؟',
      input: 'typed',
      answer: 'عُمان',
      aliases: ['عمان', 'سلطنة عمان'],
    },
    { prompt: 'أي دولة؟', input: 'typed', answer: 'الأردن', aliases: ['اردن'] },
  ],
  'EDITOR_PICK',
);
slideshow(
  'slideshow-4',
  'Landmarks',
  'en',
  'geography',
  'world',
  29,
  [
    {
      prompt: 'Where is this?',
      input: 'mcq',
      options: ['Paris', 'Rome', 'Madrid'],
      correct: 0,
    },
    {
      prompt: 'Where is this?',
      input: 'mcq',
      options: ['Agra', 'Delhi', 'Mumbai'],
      correct: 0,
    },
  ],
  'CURATOR_PICK',
);
slideshow(
  'slideshow-5',
  'مطربين من الصورة',
  'ar-EG',
  'music',
  'arabic-classics',
  31,
  [
    {
      prompt: 'من هذا؟',
      input: 'typed',
      answer: 'عبد الحليم حافظ',
      aliases: ['عبد الحليم', 'العندليب'],
    },
    {
      prompt: 'من هذه؟',
      input: 'typed',
      answer: 'أم كلثوم',
      aliases: ['ام كلثوم', 'كوكب الشرق'],
    },
    {
      prompt: 'من هذا؟',
      input: 'voice',
      answer: 'محمد منير',
      aliases: ['منير', 'الكينج'],
    },
  ],
  'FEATURED',
);

// ─── PICTURE_BOX ──────────────────────────────────────────────────
function pictureBox(
  id: string,
  title: string,
  lang: Fixture['lang'],
  category: string,
  subcategory: string,
  imgStart: number,
  boxes: Array<{ prompt: string; answer: string; aliases?: string[] }>,
  status: Fixture['status'],
) {
  add({
    id,
    title,
    description: title,
    lang,
    format: 'PICTURE_BOX',
    category,
    subcategory,
    difficulty: 'MEDIUM',
    status,
    doc: {
      version: 1,
      format: 'PICTURE_BOX',
      settings: settings('PICTURE_BOX', {
        timeLimitSec: 120,
        allowedInputs: ['typed', 'handwriting', 'voice'],
      }),
      media: boxes.map((_, i) => img(imgStart + i)),
      items: boxes.map((b, i) => ({
        id: `pb${i}`,
        prompt: { kind: 'text', text: b.prompt },
        input: { kind: 'typed' },
        answer: { canonical: b.answer, aliases: b.aliases ?? [] },
        mediaId: `img${imgStart + i}`,
      })),
    },
  });
}
pictureBox(
  'picturebox-1',
  'ممثلون مصريون',
  'ar-EG',
  'movies',
  'egyptian-cinema',
  40,
  [
    { prompt: 'بطل "الزوجة الثانية"', answer: 'شكري سرحان' },
    { prompt: 'الزعيم', answer: 'عادل إمام', aliases: ['عادل امام'] },
    { prompt: 'بطل "الأرض"', answer: 'محمود المليجي' },
  ],
  'FEATURED',
);
pictureBox(
  'picturebox-2',
  'Monuments',
  'en',
  'history',
  'world-history',
  43,
  [
    {
      prompt: 'Roman amphitheatre',
      answer: 'Colosseum',
      aliases: ['The Colosseum'],
    },
    { prompt: 'Inca city in the clouds', answer: 'Machu Picchu' },
    {
      prompt: 'Giza wonder',
      answer: 'Great Pyramid',
      aliases: ['Pyramid of Khufu', 'Pyramids of Giza'],
    },
  ],
  'LAB',
);
pictureBox(
  'picturebox-3',
  'سيارات',
  'ar-SA',
  'miscellaneous',
  'cars',
  46,
  [
    { prompt: 'الشعار ذو النجمة', answer: 'مرسيدس', aliases: ['مرسيدس بنز'] },
    { prompt: 'الحصان الجامح', answer: 'فيراري' },
  ],
  'CURATOR_PICK',
);
pictureBox(
  'picturebox-4',
  'أكلات مصرية',
  'ar-EG',
  'food',
  'egyptian-food',
  48,
  [
    { prompt: 'عدس ورز ومكرونة', answer: 'كشري', aliases: ['الكشري'] },
    { prompt: 'فول مقلي بالخضار', answer: 'طعمية', aliases: ['فلافل'] },
    { prompt: 'ورق خضرة بالثوم', answer: 'ملوخية', aliases: ['الملوخية'] },
  ],
  'EDITOR_PICK',
);
pictureBox(
  'picturebox-5',
  'Footballers',
  'en',
  'sports',
  'football-world',
  51,
  [
    {
      prompt: 'Egyptian king at Liverpool',
      answer: 'Mohamed Salah',
      aliases: ['Salah', 'Mo Salah'],
    },
    {
      prompt: 'Portuguese at Al Nassr',
      answer: 'Cristiano Ronaldo',
      aliases: ['Ronaldo', 'CR7'],
    },
    { prompt: 'Argentinian GOAT', answer: 'Lionel Messi', aliases: ['Messi'] },
  ],
  'FEATURED',
);

// ─── write ────────────────────────────────────────────────────────
mkdirSync(OUT, { recursive: true });
for (const f of readdirSync(OUT))
  if (f.endsWith('.json')) unlinkSync(resolve(OUT, f));
let bad = 0;
for (const f of fixtures) {
  const problems = validateDocumentSemantics(f.doc);
  if (problems.length) {
    bad += 1;
    console.error(`${f.id}: ${problems.join('; ')}`);
  }
  writeFileSync(
    resolve(OUT, `${f.id}.json`),
    JSON.stringify(f, null, 2) + '\n',
  );
}
const perFormat = fixtures.reduce<Record<string, number>>(
  (acc, f) => ({ ...acc, [f.format]: (acc[f.format] ?? 0) + 1 }),
  {},
);
console.log(`wrote ${fixtures.length} fixtures`, perFormat);
if (bad) process.exit(1);
