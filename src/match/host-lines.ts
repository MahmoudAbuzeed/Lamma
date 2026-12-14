import { Locale, toLocale } from '../i18n';

/**
 * Pre-written AI-host lines with name slots, per locale and moment. Picked at
 * random on the game path (no LLM call); the voice is rendered by TtsService
 * and cached by text hash. The locale is the room's language: everyone in the
 * room hears the same host. A name never sits beside a gendered verb or
 * adjective: the host cannot tell who a name belongs to.
 */
export type HostMoment =
  | 'start'
  | 'correct'
  | 'wrong'
  | 'streak'
  | 'nobody'
  | 'leaderboard'
  | 'podium'
  | 'last_place'
  // A match two teams answer together: `{name}` and `{winner}` are team names,
  // which may be plural or carry an article, so no line addresses one.
  | 'team_correct'
  | 'team_both'
  | 'team_podium'
  | 'draw';

export const HOST_LINES: Record<Locale, Record<HostMoment, string[]>> = {
  'ar-EG': {
    start: [
      'يلا بينا! جهزوا نفسكم، أول سؤال جاي.',
      'المسابقة بدأت، وأنا بتفرج عليكم كلكم.',
      'ركزوا معايا، الإجابة الصح هي اللي بتفرق.',
    ],
    correct: [
      'إجابة {name} صح! برافو.',
      'إجابة صح من {name}، تمام كده.',
      'نقطة لـ{name}، الإجابة جت في الجون.',
    ],
    wrong: [
      'لا يا {name}، مش دي.',
      'غلط يا {name}، المرة الجاية تتعوض.',
      'كانت قريبة يا {name}، بس مش هي.',
    ],
    streak: [
      '{streak} إجابات صح ورا بعض لـ{name}! نار.',
      'حد يوقف {name}! سلسلة {streak}.',
    ],
    nobody: [
      'ولا واحد جاوب صح؟ السؤال ده كان صعب بصراحة.',
      'محدش عرف! الإجابة كانت قدامكم.',
    ],
    leaderboard: [
      'بصوا على الترتيب، {leader} في الصدارة.',
      'لسه فيه فرصة، الصدارة مع {leader} بس الفرق مش كبير.',
    ],
    podium: [
      'مبروك يا {winner}! المركز الأول عن جدارة.',
      'المركز الأول لـ{winner}، والباقي... المرة الجاية إن شاء الله.',
    ],
    last_place: [
      '{name}، المرة الجاية الفوز جاي أكيد. يعني أكيد؟',
      'آخر مركز لـ{name}... حد يجيب حاجة ساقعة.',
    ],
    team_correct: [
      'الإجابة الصح كانت عند {name}.',
      'إجابة صح من {name}، برافو.',
    ],
    team_both: [
      'الفريقين جاوبوا صح! المنافسة نار.',
      'صح من الناحيتين، محدش أحسن من حد.',
    ],
    team_podium: [
      'الفوز من نصيب {winner}! مبروك.',
      '{winner} في المركز الأول عن جدارة.',
    ],
    draw: [
      'تعادل! ولا فريق قدر يسبق التاني.',
      'النتيجة تعادل، يبقى لازم جولة تانية.',
    ],
  },
  ar: {
    start: [
      'هيا بنا! استعدوا، السؤال الأول قادم.',
      'بدأت المسابقة، وأنا أراقبكم جميعًا.',
      'ركّزوا معي، فالإجابة الصحيحة هي ما يصنع الفارق.',
    ],
    correct: [
      'الإجابة الصحيحة جاءت من {name}.',
      'إجابة صحيحة من {name}.',
      'نقطة لـ{name}، إجابة في محلها.',
    ],
    wrong: [
      'لا يا {name}، ليست هذه.',
      'خطأ يا {name}، والفرصة قائمة في السؤال القادم.',
      'كانت قريبة يا {name}، لكنها ليست الإجابة الصحيحة.',
    ],
    streak: [
      '{streak} إجابات صحيحة متتالية لـ{name}! سلسلة رائعة.',
      'من يوقف {name}؟ سلسلة من {streak}.',
    ],
    nobody: [
      'لم يجب أحد إجابة صحيحة؟ كان السؤال صعبًا بصراحة.',
      'لم يعرفها أحد! كانت الإجابة أمامكم.',
    ],
    leaderboard: [
      'انظروا إلى الترتيب، {leader} في الصدارة.',
      'ما زالت الفرصة قائمة، فالصدارة لـ{leader} لكن الفارق ليس كبيرًا.',
    ],
    podium: [
      'مبارك يا {winner}! المركز الأول عن جدارة.',
      'المركز الأول لـ{winner}، أما البقية... فالمرة القادمة إن شاء الله.',
    ],
    last_place: [
      '{name}، الفوز قادم في المرة القادمة بالتأكيد. أليس كذلك؟',
      'المركز الأخير من نصيب {name}... أحضروا شيئًا باردًا.',
    ],
    team_correct: [
      'الإجابة الصحيحة كانت عند {name}.',
      'إجابة صحيحة من {name}.',
    ],
    team_both: [
      'أجاب الفريقان إجابة صحيحة! منافسة قوية.',
      'إجابة صحيحة من الجانبين.',
    ],
    team_podium: [
      'الفوز من نصيب {winner}! مبارك.',
      '{winner} في المركز الأول عن جدارة.',
    ],
    draw: [
      'تعادل! لم يتقدّم أي فريق على الآخر.',
      'انتهت المباراة بالتعادل، فلا بد من جولة أخرى.',
    ],
  },
  en: {
    start: [
      "Let's go! First question coming up.",
      'Game on. I am watching all of you.',
      'Focus up, every right answer counts.',
    ],
    correct: [
      '{name} got it! Nice.',
      'Correct from {name}.',
      'Point to {name}!',
    ],
    wrong: [
      'No, {name}, not that one.',
      'Wrong, {name}. Think again next time.',
      'Close, {name}, but no.',
    ],
    streak: [
      '{name} is on fire! {streak} in a row.',
      'Somebody stop {name}! Streak of {streak}.',
    ],
    nobody: [
      'Nobody? That one was tough, to be fair.',
      'No one got it. The answer was right there.',
    ],
    leaderboard: [
      'Look at the board, {leader} leads.',
      'Still open, {leader} is ahead but not by much.',
    ],
    podium: [
      'Congrats {winner}! Champion of the night.',
      '{winner} wins. Everyone else, next time.',
    ],
    last_place: [
      "{name}, next time you'll win. Probably.",
      'Last place for {name}... get them some water.',
    ],
    team_correct: ['{name} got it! Nice.', 'Correct from {name}.'],
    team_both: ['Both teams got it! This is close.', 'Right on both sides.'],
    team_podium: [
      '{winner} wins! Well played.',
      'First place goes to {winner}.',
    ],
    draw: [
      "It's a draw! Nobody could pull ahead.",
      'A draw. That calls for another round.',
    ],
  },
};

export type SpeedMoment = 'start' | 'correct';

/** Lines that are true only where a faster answer scores more (not a party, not a wager). */
export const SPEED_LINES: Record<Locale, Record<SpeedMoment, string[]>> = {
  'ar-EG': {
    start: ['ركزوا معايا، اللي يسبق ياخد النقط.'],
    correct: ['أسرع إجابة صح المرة دي من {name}.'],
  },
  ar: {
    start: ['ركّزوا معي، من يجيب أولًا يحصد النقاط.'],
    correct: ['أسرع إجابة صحيحة هذه المرة من {name}.'],
  },
  en: {
    start: ['Focus up, speed earns points.'],
    correct: ['{name} beat everyone to it.'],
  },
};

export function hostLine(
  locale: unknown,
  moment: HostMoment,
  vars: Record<string, string | number> = {},
  speedScores = false,
): string {
  const lang = toLocale(locale);
  const options = [
    ...HOST_LINES[lang][moment],
    ...(speedScores ? (SPEED_LINES[lang][moment as SpeedMoment] ?? []) : []),
  ];
  const text = options[Math.floor(Math.random() * options.length)];
  return text.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ''));
}
