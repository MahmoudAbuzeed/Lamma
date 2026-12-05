import { TERMS, scanTerms } from './lexicon';

const codes = (text: string) =>
  scanTerms(text).map((h) => `${h.level}:${h.code}`);

describe('term lists', () => {
  it.each([
    'عاصمة إسرائيل',
    'دولة اسرائيل',
    'الجيش الإسرائيلي',
    'والإسرائيليون',
    'Israel',
    'an Israeli city',
    'Cities of Israel',
    'the capital of Israel',
    'الحركة الصهيونية',
    'تل أبيب',
    'الكنيست',
    'للكنيست',
    'الموساد',
    'مناحم بيغن',
    'the Knesset',
  ])('names Israel: %s', (text) => {
    expect(codes(text)).toContain('block:israel_named');
  });

  it.each([
    'بني إسرائيل',
    'يا بني إسرائيل',
    'لبني إسرائيل',
    'بنو إسرائيل',
    'سورة بني إسرائيل',
    'the Children of Israel',
    'the twelve tribes of Israel',
    'Bani Israel',
    'كنيسته القديمة',
    'بيغني في الفرح',
    'انعكاس الضوء',
  ])('does not: %s', (text) => {
    expect(codes(text)).not.toContain('block:israel_named');
  });

  it.each([
    'اللغة العبرية',
    'ميناء إيلات',
    'خط بارليف',
    'حرب الأيام الستة',
    'اتفاقية كامب ديفيد',
    'حرب يوم الغفران',
    'the Six Day War',
  ])('may imply it: %s', (text) => {
    expect(codes(text)).toContain('review:israel_implied');
  });

  it.each([
    'إله الشمس',
    'الإله عند الإغريق',
    'آلهة الإغريق',
    'إلهة الحب',
    'للإله',
    'كبير الآلهة زيوس',
    'أوزوريس وإيزيس',
    'الإله رع',
    'the god of war',
    'a Greek goddess',
    'Zeus',
  ])('names another god: %s', (text) => {
    expect(codes(text)).toContain('block:other_god');
  });

  it.each([
    'لا إله إلا الله',
    'إله واحد',
    'إله موسى',
    'إلهكم إله واحد',
    'آلة موسيقية',
    'رجل ورع',
    'الجنرال باتون',
    'توت عنخ آمون',
  ])('does not: %s', (text) => {
    expect(codes(text)).not.toContain('block:other_god');
    expect(codes(text)).not.toContain('review:other_god');
  });

  it('leaves a doubtful god name to a reader', () => {
    expect(codes('معبد آمون')).toEqual(
      expect.arrayContaining(['review:other_religion', 'review:other_god']),
    );
    expect(codes('أسطورة قديمة')).toContain('review:other_god');
    expect(codes('an old myth')).toContain('review:other_god');
  });

  it.each([
    'الكريسماس',
    'بابا نويل',
    'الهالوين',
    'عيد الحب',
    'عيد الفصح',
    'عيد الميلاد المجيد',
    'Christmas',
    "Valentine's Day",
    'Easter eggs',
  ])('another feast: %s', (text) => {
    expect(codes(text)).toContain('block:other_feast');
  });

  it.each(['جزيرة عيد الفصح', 'Easter Island', 'عيد الفطر', 'عيد الأضحى'])(
    'no feast: %s',
    (text) => {
      expect(codes(text)).not.toContain('block:other_feast');
    },
  );

  it('reads scriptures and other faiths', () => {
    expect(codes('الكتاب المقدس')).toContain('block:other_scripture');
    expect(codes('العهد القديم')).toContain('block:other_scripture');
    expect(codes('the Bible')).toContain('block:other_scripture');
    expect(codes('الإنجيل والتوراة')).toEqual([
      'review:other_scripture',
      'review:other_scripture',
    ]);
    for (const text of [
      'كنيسة القيامة',
      'كنيسته',
      'كاتدرائية نوتردام',
      'دير سانت كاترين',
      'للبابا',
      'الفاتيكان',
      'راهب بوذي',
      'a cathedral',
    ])
      expect(codes(text)).toContain('review:other_religion');
    for (const text of ['الصليب الأحمر', 'الحروب الصليبية', 'دير الزور'])
      expect(codes(text)).toEqual([]);
  });

  it('gives the words as written, with their place', () => {
    const text = 'زار «الفاتيكان» سنة 1990';
    const [hit] = scanTerms(text);
    expect(hit).toMatchObject({
      rule: 'religion',
      level: 'review',
      code: 'other_religion',
      term: 'الفاتيكان',
    });
    expect(text.slice(hit.start, hit.end)).toBe('الفاتيكان');
  });

  it('never reads inside an ayah, and keeps one hit a word', () => {
    const text = 'كل الطعام كان حلا لبني إسرائيل ثم إسرائيل';
    const first = text.indexOf('إسرائيل');
    const last = text.lastIndexOf('إسرائيل');
    expect(scanTerms(text).map((h) => h.start)).toEqual([last]);
    expect(scanTerms(text, [{ start: 0, end: text.length }])).toEqual([]);
    expect(first).toBeLessThan(last);
    // The full name is a certain hit: the doubtful one on «مناحم» is dropped.
    expect(codes('مناحم بيغن')).toEqual(['block:israel_named']);
    expect(scanTerms('')).toEqual([]);
  });

  it('holds a rule, a level and a pattern in every term', () => {
    for (const term of TERMS) {
      expect(['palestine', 'religion']).toContain(term.rule);
      expect(['block', 'review']).toContain(term.level);
      expect(term.word ?? term.phrase).toBeInstanceOf(RegExp);
    }
  });
});
