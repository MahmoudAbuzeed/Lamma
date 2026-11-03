import { Locale, toLocale } from '../i18n';

/**
 * Pre-written AI-host lines with name slots, per locale and moment. Picked at
 * random on the game path (no LLM call); the voice is rendered by TtsService
 * and cached by text hash. The locale is the room's language: everyone in the
 * room hears the same host.
 */
export type HostMoment =
  | 'start'
  | 'correct'
  | 'wrong'
  | 'streak'
  | 'nobody'
  | 'leaderboard'
  | 'podium'
  | 'last_place';

export const HOST_LINES: Record<Locale, Record<HostMoment, string[]>> = {
  'ar-EG': {
    start: [
      'يلا بينا! جهزوا نفسكم، أول سؤال جاي.',
      'ركزوا معايا، اللي يسبق ياخد النقط.',
      'المسابقة بدأت، وأنا بتفرج عليكم كلكم.',
    ],
    correct: [
      '{name} جاب الإجابة! برافو عليك.',
      'إجابة صح من {name}، شاطر.',
      '{name} سابقكم كلكم المرة دي.',
    ],
    wrong: [
      'لا يا {name}، مش دي.',
      'غلط يا {name}، فكر تاني المرة الجاية.',
      'قريب يا {name} بس مش صح.',
    ],
    streak: [
      '{name} ولع! {streak} إجابات ورا بعض.',
      'حد يوقف {name}! سلسلة {streak}.',
    ],
    nobody: [
      'ولا واحد جاوب صح؟ السؤال ده كان صعب بصراحة.',
      'محدش عرف! الإجابة كانت قدامكم.',
    ],
    leaderboard: [
      'بصوا على الترتيب، {leader} في الصدارة.',
      'لسه فيه فرصة، {leader} متقدم بس مش بعيد.',
    ],
    podium: [
      'مبروك يا {winner}! بطل الليلة.',
      '{winner} كسب، والباقي... المرة الجاية إن شاء الله.',
    ],
    last_place: [
      '{name}، المرة الجاية هتكسب أكيد. يعني أكيد؟',
      'آخر مركز لـ {name}... جيبوله حاجة ساقعة.',
    ],
  },
  ar: {
    start: [
      'هيا بنا! استعدوا، السؤال الأول قادم.',
      'ركّزوا معي، من يجيب أولًا يحصد النقاط.',
      'بدأت المسابقة، وأنا أراقبكم جميعًا.',
    ],
    correct: [
      '{name} أصاب الإجابة! أحسنت.',
      'إجابة صحيحة من {name}.',
      '{name} سبقكم جميعًا هذه المرة.',
    ],
    wrong: [
      'لا يا {name}، ليست هذه.',
      'خطأ يا {name}، فكّر جيدًا في المرة القادمة.',
      'اقتربت يا {name}، لكنها ليست الإجابة الصحيحة.',
    ],
    streak: [
      '{name} متألق! {streak} إجابات متتالية.',
      'من يوقف {name}؟ سلسلة من {streak}.',
    ],
    nobody: [
      'لم يجب أحد إجابة صحيحة؟ كان السؤال صعبًا بصراحة.',
      'لم يعرفها أحد! كانت الإجابة أمامكم.',
    ],
    leaderboard: [
      'انظروا إلى الترتيب، {leader} في الصدارة.',
      'ما زالت الفرصة قائمة، {leader} متقدم لكن ليس ببعيد.',
    ],
    podium: [
      'مبارك يا {winner}! بطل هذه الليلة.',
      'فاز {winner}، أما البقية... فالمرة القادمة إن شاء الله.',
    ],
    last_place: [
      '{name}، في المرة القادمة ستفوز بالتأكيد. أليس كذلك؟',
      'المركز الأخير من نصيب {name}... أحضروا له شيئًا باردًا.',
    ],
  },
  en: {
    start: [
      "Let's go! First question coming up.",
      'Focus up, speed earns points.',
      'Game on. I am watching all of you.',
    ],
    correct: [
      '{name} got it! Nice.',
      'Correct from {name}.',
      '{name} beat everyone to it.',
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
  },
};

export function hostLine(
  locale: unknown,
  moment: HostMoment,
  vars: Record<string, string | number> = {},
): string {
  const bank = HOST_LINES[toLocale(locale)];
  const options = bank[moment];
  const text = options[Math.floor(Math.random() * options.length)];
  return text.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ''));
}
