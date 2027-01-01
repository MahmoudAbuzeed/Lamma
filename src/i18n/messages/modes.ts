import { defineMessages } from '../translator';

/**
 * Display names of the official modes. The database keeps the English text;
 * these override `name`/`description` on official rows at read time.
 */
export const modes = defineMessages({
  'classic.name': { 'ar-EG': 'كلاسيك', ar: 'كلاسيكي', en: 'Classic' },
  'classic.description': {
    'ar-EG': 'ترتيب حر، تايمر واحد للكويز كله، والتلميحات ظاهرة.',
    ar: 'ترتيب حر، مؤقت واحد للاختبار كله، مع إظهار التلميحات.',
    en: 'Free order, one timer for the whole quiz, hints shown.',
  },
  'minefield.name': {
    'ar-EG': 'حقل ألغام',
    ar: 'حقل الألغام',
    en: 'Minefield',
  },
  'minefield.description': {
    'ar-EG': 'غلطة واحدة وتخلص الكويز.',
    ar: 'إجابة خاطئة واحدة تنهي الاختبار.',
    en: 'One wrong answer ends the quiz.',
  },
  'forced-order.name': {
    'ar-EG': 'بالترتيب',
    ar: 'الترتيب الإجباري',
    en: 'Forced Order',
  },
  'forced-order.description': {
    'ar-EG': 'لازم تجاوب بالترتيب واحدة ورا التانية.',
    ar: 'يجب تقديم الإجابات بالتسلسل.',
    en: 'Answers must be given in sequence.',
  },
  'random-order.name': {
    'ar-EG': 'ترتيب عشوائي',
    ar: 'ترتيب عشوائي',
    en: 'Random Order',
  },
  'random-order.description': {
    'ar-EG': 'الأسئلة بتتخلط كل مرة تلعب.',
    ar: 'تُخلط الأسئلة في كل مرة تُلعب.',
    en: 'Questions are shuffled every play.',
  },
  'sudden-death.name': {
    'ar-EG': 'الموت المفاجئ',
    ar: 'الموت المفاجئ',
    en: 'Sudden Death',
  },
  'sudden-death.description': {
    'ar-EG': 'عشر ثواني لكل سؤال، وغلطة واحدة تطلعك.',
    ar: 'عشر ثوانٍ لكل سؤال، وإجابة خاطئة واحدة تُقصيك.',
    en: 'Ten seconds per item; one wrong answer and you are out.',
  },
  'speed-run.name': {
    'ar-EG': 'سباق سرعة',
    ar: 'سباق السرعة',
    en: 'Speed Run',
  },
  'speed-run.description': {
    'ar-EG': 'كل ما تجاوب أسرع تكسب نقط أكتر، في وقت السؤال اللي اخترته.',
    ar: 'كلما أجبت أسرع كسبت نقاطًا أكثر، في وقت السؤال الذي اخترته.',
    en: 'The faster the answer, the more points, in the time you chose for a question.',
  },
  'wager-party.name': {
    'ar-EG': 'حفلة رهان',
    ar: 'حفلة الرهان',
    en: 'Wager Party',
  },
  'wager-party.description': {
    'ar-EG': 'راهن بنقطك على قد ما انت متأكد قبل كل إجابة.',
    ar: 'راهن بنقاطك بقدر ثقتك قبل كل إجابة.',
    en: 'Bet points on how sure you are before each answer.',
  },
  'buzzer.name': { 'ar-EG': 'الزرار', ar: 'الجرس', en: 'Buzzer' },
  'buzzer.description': {
    'ar-EG': 'أول واحد يدوس يجاوب، ولو غلط يتقفل عليه.',
    ar: 'أول من يضغط الجرس يجيب، والخطأ يُقصيك من السؤال.',
    en: 'First to buzz answers; a wrong answer locks you out.',
  },
  'live-5.name': { 'ar-EG': 'لايف 5', ar: 'لايف 5', en: 'Live 5' },
  'live-5.description': {
    'ar-EG': 'خمس أسئلة اختيارات سريعة، عشر ثواني لكل سؤال.',
    ar: 'خمسة أسئلة اختيار من متعدد سريعة، عشر ثوانٍ لكل سؤال.',
    en: 'Five quick multiple-choice items, ten seconds each.',
  },
  'showdown.name': { 'ar-EG': 'شو داون', ar: 'شو داون', en: 'Showdown' },
  'showdown.description': {
    'ar-EG': 'واحد لواحد: أول إجابة صح تاخد السؤال.',
    ar: 'مواجهة ثنائية: أول إجابة صحيحة تحسم السؤال.',
    en: 'One on one: the first correct answer takes the item.',
  },
  'trivia-bingo.name': {
    'ar-EG': 'بينجو',
    ar: 'بينجو المعلومات',
    en: 'Trivia Bingo',
  },
  'trivia-bingo.description': {
    'ar-EG': 'املا كارت 5×5، وأول خط كامل يكسب.',
    ar: 'املأ بطاقة 5×5، وأول خط مكتمل يفوز.',
    en: 'Fill a 5×5 card; the first full line wins.',
  },
  'party.name': { 'ar-EG': 'حفلة لمّة', ar: 'حفلة لمّة', en: 'Party' },
  'party.description': {
    'ar-EG':
      'نقط ثقة من 1 لحد عدد الأسئلة، المضيف هو الحكم، وسؤال حسم بالرهان في الآخر.',
    ar: 'نقاط ثقة من 1 إلى عدد الأسئلة، والمضيف هو الحكم، وسؤال حسم بالرهان في النهاية.',
    en: 'Confidence points 1..N, a referee host and a wagered finale.',
  },
  'teams.name': { 'ar-EG': 'فريقين', ar: 'فريقان', en: 'Teams' },
  'teams.description': {
    'ar-EG': 'فريقين: كل واحد يقترح إجابة، والكابتن يثبّت إجابة الفريق.',
    ar: 'فريقان: يقترح كل لاعب إجابة، ويثبّت القائد إجابة الفريق.',
    en: 'Two teams: everyone suggests, the captain locks one answer for the team.',
  },
  'where-is-it.name': {
    'ar-EG': 'فين ده؟',
    ar: 'أين هذا؟',
    en: 'Where is it?',
  },
  'where-is-it.description': {
    'ar-EG': 'شوف الصورة وحط الدبوس على الكورة: كل ما تقرّب تاخد نقط أكتر.',
    ar: 'انظر إلى الصورة وضع الدبوس على الكرة الأرضية: كلما اقتربت زادت نقاطك.',
    en: 'Look at the photo and drop a pin on the globe: the nearer, the more points.',
  },
  'hidden-picture.name': {
    'ar-EG': 'الصورة المستخبية',
    ar: 'الصورة المخفية',
    en: 'Hidden picture',
  },
  'hidden-picture.description': {
    'ar-EG':
      'المربعات بتتشال من على الصورة واحد واحد: كل ما تعرفها أسرع تاخد نقط أكتر.',
    ar: 'تُرفع المربعات عن الصورة واحدًا تلو الآخر: كلما أجبت أبكر زادت نقاطك.',
    en: 'Tiles lift off a photo one by one: the earlier the right answer, the more points.',
  },
  'quick-eye.name': {
    'ar-EG': 'العين السريعة',
    ar: 'العين السريعة',
    en: 'Quick Eye',
  },
  'quick-eye.description': {
    'ar-EG': 'كارتين فيهم صورة واحدة مشتركة: أول واحد يدوس عليها ياخد النقطة.',
    ar: 'بطاقتان بينهما صورة واحدة مشتركة: أول من يضغط عليها يأخذ النقطة.',
    en: 'Two cards share exactly one picture: the first to tap it takes the point.',
  },
  'spot-the-difference.name': {
    'ar-EG': 'الفرق فين؟',
    ar: 'أين الفرق؟',
    en: 'Spot the difference',
  },
  'spot-the-difference.description': {
    'ar-EG': 'صورتين شبه بعض إلا في 5 حاجات: كل فرق لأول واحد يدوس عليه.',
    ar: 'صورتان متشابهتان إلا في 5 أشياء: كل فرق لأول من يضغط عليه.',
    en: 'Two photos that look the same but for five things: each one belongs to whoever taps it first.',
  },
  'memory-pairs.name': {
    'ar-EG': 'كروت الذاكرة',
    ar: 'بطاقات الذاكرة',
    en: 'Memory',
  },
  'memory-pairs.description': {
    'ar-EG': 'اقلب كارتين: الصورة وفزورتها جوز، والجوز بيديك دور كمان.',
    ar: 'اقلب بطاقتين: الصورة ولغزها زوج، والزوج يمنحك دورًا آخر.',
    en: 'Turn two cards over: a picture and the riddle it answers are a pair, and a pair plays again.',
  },
  'draw-and-guess.name': {
    'ar-EG': 'ارسم وخمّن',
    ar: 'ارسم وخمّن',
    en: 'Draw and guess',
  },
  'draw-and-guess.description': {
    'ar-EG':
      'واحد يرسم كلمة سر والباقي يكتبوا هي إيه: اللي يعرفها الأول ياخد نقط أكتر.',
    ar: 'لاعب يرسم كلمة سرية والبقية يكتبون ما هي: من يعرفها أولًا يأخذ نقاطًا أكثر.',
    en: 'One player draws a secret word and the others type what it is: the sooner, the more points.',
  },
  'aflam.name': { 'ar-EG': 'أفلام', ar: 'أفلام', en: 'Aflam' },
  'aflam.description': {
    'ar-EG': 'فريقين: مثّل الفيلم قدام الكاميرا من غير ولا كلمة وفريقك يخمّن.',
    ar: 'فريقان: مثِّل الفيلم أمام الكاميرا دون كلمة واحدة وفريقك يخمّن.',
    en: 'Two teams: act a film on camera without a word while your team guesses.',
  },
});
