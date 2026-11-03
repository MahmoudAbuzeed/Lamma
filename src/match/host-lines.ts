/**
 * Pre-written AI-host lines with name slots, per locale and moment. Picked at
 * random on the game path (no LLM call); the voice is rendered by TtsService
 * and cached by text hash.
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

const LINES: Record<string, Record<HostMoment, string[]>> = {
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
  'ar-SA': {
    start: [
      'يالله نبدأ! أول سؤال بعد شوي.',
      'ركزوا، السرعة لها نقاط.',
      'بدأنا، وأنا أراقبكم.',
    ],
    correct: [
      '{name} جاوب صح! كفو.',
      'إجابة صحيحة من {name}.',
      '{name} سبقكم هالمرة.',
    ],
    wrong: [
      'لا يا {name}، مو هذي.',
      'خطأ يا {name}، حاول مرة ثانية.',
      'قريب يا {name} بس مو صح.',
    ],
    streak: [
      '{name} مشتعل! {streak} إجابات ورا بعض.',
      'أحد يوقف {name}! سلسلة {streak}.',
    ],
    nobody: [
      'ولا أحد جاوب صح؟ السؤال كان صعب بصراحة.',
      'محد عرفها! الإجابة كانت قدامكم.',
    ],
    leaderboard: [
      'شوفوا الترتيب، {leader} بالصدارة.',
      'لسا فيه فرصة، {leader} متقدم بس مو بعيد.',
    ],
    podium: [
      'مبروك يا {winner}! بطل الليلة.',
      '{winner} فاز، والباقي... المرة الجاية.',
    ],
    last_place: [
      '{name}، المرة الجاية تفوز أكيد.',
      'آخر مركز لـ {name}... عادي.',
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
  locale: string,
  moment: HostMoment,
  vars: Record<string, string | number> = {},
): string {
  const bank = LINES[locale] ?? LINES['ar-EG'];
  const options = bank[moment];
  const text = options[Math.floor(Math.random() * options.length)];
  return text.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ''));
}
