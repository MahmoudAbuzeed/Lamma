import { LegalLang } from '../app-link.legal';

/** Every question the launch catalogue holds is at least this many (a spec counts them). */
export const QUESTIONS_FLOOR = 24000;

export type NourMood =
  'idle' | 'thinking' | 'celebrate' | 'oops' | 'happy' | 'cheer' | 'wow';

export type StoreKind = 'app_store' | 'testflight' | 'play';

/** A jewel tone of the app's glass panes. */
export type Hue =
  | 'ruby'
  | 'amethyst'
  | 'emerald'
  | 'sapphire'
  | 'indigo'
  | 'ember'
  | 'amber'
  | 'rose'
  | 'slate';

export interface LandingCopy {
  title: string;
  description: string;
  brand: string;
  nav: { get: string; switchLabel: string; switchLang: string };
  hero: { lines: [string, string]; body: string; markAlt: string };
  store: {
    /** The small line above a store's name once its link is set. */
    lead: Record<StoreKind, string>;
    name: Record<StoreKind, string>;
    soonLead: string;
    /** `{store}` is the store's name. */
    soonToast: string;
    soonNote: string;
  };
  demo: {
    title: string;
    body: string;
    hello: string;
    progress: string;
    skip: string;
    right: string;
    /** `{answer}` is the right answer. */
    wrong: string;
    typedRight: string;
    typedHint: string;
    typedPlaceholder: string;
    trueLabel: string;
    falseLabel: string;
    /** `{n}` of `{total}`. */
    score: string;
    perfect: string;
    rematch: string;
    again: string;
    get: string;
    questions: [
      { prompt: string; options: string[]; answer: number },
      { prompt: string; answer: boolean; after: string },
      { prompt: string; accept: string[]; shown: string },
    ];
  };
  doors: {
    title: string;
    solo: { name: string; body: string; alt: string };
    party: { name: string; body: string; alt: string };
  };
  party: {
    title: string;
    body: string;
    steps: { title: string; body: string; screen: string; alt: string }[];
  };
  formats: {
    title: string;
    body: string;
    chips: { emoji: string; label: string }[];
    alts: [string, string, string];
  };
  topics: {
    title: string;
    /** `{count}` is the formatted number of questions. */
    body: string;
    tiles: { emoji: string; label: string; hue: Hue }[];
  };
  nour: {
    title: string;
    body: string;
    moods: { mood: NourMood; label: string; line: string }[];
  };
  looks: {
    title: string;
    body: string;
    classic: string;
    blossom: string;
    alt: string;
  };
  promises: { title: string; body: string }[];
  outro: { title: string; body: string };
  footer: { rights: string };
}

export const LANDING: Record<LegalLang, LandingCopy> = {
  ar: {
    title: 'لمّة: لعبة أسئلة مع صحابك',
    description:
      'لعبة أسئلة ومسابقات بالمصري: جرعة جديدة كل يوم لوحدك، وسهرة كاملة مع صحابك. من غير إعلانات.',
    brand: 'لمّة',
    nav: { get: 'نزّل لمّة', switchLabel: 'English', switchLang: 'en' },
    hero: {
      lines: ['لِمّ صحابك،', 'واللعب علينا.'],
      body: 'لمّة لعبة أسئلة بالمصري. جرعة جديدة كل يوم لوحدك، وسهرة كاملة مع صحابك على ترابيزة واحدة. ومن غير ولا إعلان.',
      markAlt: 'شعار لمّة: صحاب ملمومين حوالين علامة استفهام',
    },
    store: {
      lead: {
        app_store: 'نزّلها من',
        testflight: 'جرّبها على',
        play: 'نزّلها من',
      },
      name: {
        app_store: 'App Store',
        testflight: 'TestFlight',
        play: 'Google Play',
      },
      soonLead: 'قريب على',
      soonToast: 'قريب أوي على {store}. نور لسه بيظبّط آخر حاجة.',
      soonNote: 'لسه بنجهّز النسخة للمتجرين. قريب أوي.',
    },
    demo: {
      title: 'جرّب بنفسك',
      body: '3 أسئلة على السريع، ونور بيتفرّج.',
      hello: 'يلا نشوف هتعمل إيه.',
      progress: 'سؤال {n} من {total}',
      skip: 'عدّي',
      right: 'صح! برافو عليك.',
      wrong: 'لأ، الإجابة «{answer}». بتحصل.',
      typedRight: 'اتحسبت وانت لسه بتكتب!',
      typedHint: 'بتتحسب أول ما تكتبها صح، من غير ما تدوس على حاجة.',
      typedPlaceholder: 'اكتب إجابتك',
      trueLabel: 'صح',
      falseLabel: 'غلط',
      score: '{n} من {total}',
      perfect: 'العلامة الكاملة! انت جاهز للّمة.',
      rematch: 'مش وحش. نكمّل في لمّة؟',
      again: 'العب تاني',
      get: 'نزّل لمّة',
      questions: [
        {
          prompt: 'إيه أطول نهر في أفريقيا؟',
          options: ['الكونغو', 'النيل', 'النيجر', 'الزمبيزي'],
          answer: 1,
        },
        {
          prompt: 'صح ولا غلط: القطط بتنام أكتر من 12 ساعة في اليوم.',
          answer: true,
          after: 'وأنا شاهد على كده.',
        },
        {
          prompt: 'اكتب عاصمة مصر',
          accept: ['القاهرة', 'قاهرة', 'Cairo'],
          shown: 'القاهرة',
        },
      ],
    },
    doors: {
      title: 'بابين، وانت تختار',
      solo: {
        name: 'لوحدك',
        body: 'جرعة النهارده: مسابقة جديدة كل يوم. مهام يومية، سلسلة أيام ما تتقطعش، ودوري كل أسبوع.',
        alt: 'شاشة لمّة الرئيسية: جرعة النهارده ومهام اليوم',
      },
      party: {
        name: 'لمّة',
        body: 'انت المذيع. اعمل روم، اعزم صحابك بكود، وكل واحد يجاوب من موبايله.',
        alt: 'روم لمّة بكود الدعوة واللاعبين مستنيين',
      },
    },
    party: {
      title: 'سهرة لمّة، خطوة خطوة',
      body: 'من أول الكود لحد التتويج.',
      steps: [
        {
          title: 'اعزمهم بكود',
          body: 'اعمل روم وابعت الكود، أو لينك على واتساب. محدش لازم يعمل حساب.',
          screen: 'lobby',
          alt: 'روم فيه كود الدعوة وزرار اعزم صحابك',
        },
        {
          title: 'الكل يجاوب من موبايله',
          body: 'السؤال بيظهر عند الكل، وكل واحد يكتب إجابته ويختار قيمتها.',
          screen: 'party_answers',
          alt: 'إجابات اللاعبين على سؤال في اللمّة',
        },
        {
          title: 'انت الحكم',
          body: 'شوف إجابات الكل واحكم بنفسك: صح ولا غلط.',
          screen: 'party_judge',
          alt: 'المذيع بيعلّم على كل إجابة صح أو غلط',
        },
        {
          title: 'رهانات الحسم',
          body: 'قبل آخر سؤال كل واحد يراهن بنقطه، والترتيب ممكن يتقلب.',
          screen: 'party_stakes',
          alt: 'جدول رهانات الحسم قبل السؤال الأخير',
        },
        {
          title: 'والفايز…',
          body: 'تتويج، ونقط خبرة، و«العب تاني» بدوسة واحدة.',
          screen: 'party_winner',
          alt: 'شاشة الفايز والنتيجة النهائية',
        },
      ],
    },
    formats: {
      title: 'أشكال لعب كتير',
      body: 'اكتب الإجابة وهي تتحسب أول ما تكتبها صح. اختار، رتّب، صنّف، ودوّر على البلاد على كرة أرضية بتلفّها بإيدك.',
      chips: [
        { emoji: '2328', label: 'اكتب الإجابة' },
        { emoji: '2705', label: 'اختيار من متعدد' },
        { emoji: '1f30d', label: 'كرة أرضية' },
        { emoji: '1f9e9', label: 'كلمات متقاطعة' },
        { emoji: '1f3af', label: 'دوس على الصورة' },
        { emoji: '26a1', label: 'سباق سرعة' },
        { emoji: '1f4a3', label: 'حقل ألغام' },
        { emoji: '1f480', label: 'الموت المفاجئ' },
      ],
      alts: [
        'سؤال بإجابة مكتوبة عن إفيه من فيلم',
        'لعبة الكرة الأرضية: دوس على البلد',
        'شاشة النتيجة بالنجوم والنقط',
      ],
    },
    topics: {
      title: 'مواضيع على مزاجك',
      body: 'أكتر من {count} سؤال، بالمصري والفصحى والإنجليزي.',
      tiles: [
        { emoji: '1f3ac', label: 'مين قال الإفيه ده؟', hue: 'ruby' },
        { emoji: '1f3b5', label: 'مين بيغني؟', hue: 'amethyst' },
        { emoji: '1f4ac', label: 'كمّل المثل', hue: 'emerald' },
        { emoji: '1f30d', label: 'عواصم ودول', hue: 'sapphire' },
        { emoji: '1f6a9', label: 'أعلام الدول', hue: 'indigo' },
        { emoji: '1f3db', label: 'تاريخ مصر', hue: 'ember' },
        { emoji: '1f372', label: 'أكلات مصرية', hue: 'amber' },
        { emoji: '26bd', label: 'الدوري المصري', hue: 'emerald' },
        { emoji: '1f3ee', label: 'مسلسلات رمضان', hue: 'rose' },
        { emoji: '1fa90', label: 'الفضاء والكواكب', hue: 'indigo' },
        { emoji: '1f4dc', label: 'خمّن السنة', hue: 'slate' },
        { emoji: '1f3ad', label: 'أفلام بالإيموجي', hue: 'amethyst' },
        { emoji: '1f52c', label: 'علوم ببساطة', hue: 'sapphire' },
        { emoji: '1f3fa', label: 'حضارات قديمة', hue: 'ember' },
      ],
    },
    nour: {
      title: 'ده نور',
      body: 'قط لمّة. بيفرح لما تجاوب صح، وبيتقمص لما تغلط، ومعاك في كل خطوة. دوس على مزاجه:',
      moods: [
        { mood: 'idle', label: 'رايق', line: 'بصفّر لحد ما تبدأ.' },
        {
          mood: 'thinking',
          label: 'بيفكّر',
          line: 'استنى… دي عارفها والله.',
        },
        { mood: 'celebrate', label: 'جاوبت صح', line: 'أيوه بقى! هي دي.' },
        { mood: 'oops', label: 'جاوبت غلط', line: 'مين اللي حط السؤال ده؟!' },
        {
          mood: 'happy',
          label: 'سلسلة 7 أيام',
          line: 'أسبوع من غير ما تفوّت يوم. لبست النضارة.',
        },
        {
          mood: 'cheer',
          label: 'كسبت',
          line: 'الكاس ده بتاعنا إحنا الاتنين. بس هيفضل عندي.',
        },
        { mood: 'wow', label: 'مكافأة', line: 'صندوق كامل؟ ليّا أنا؟' },
      ],
    },
    looks: {
      title: 'شكلين، وانت ومزاجك',
      body: 'كلاسيك أو وردي، فاتح أو غامق. جرّب من هنا والصفحة كلها هتتغيّر:',
      classic: 'كلاسيك',
      blossom: 'وردي',
      alt: 'شاشة لمّة الرئيسية بالشكل اللي اخترته',
    },
    promises: [
      {
        title: 'من غير إعلانات',
        body: 'ولا إعلان واحد، لا بين الأسئلة ولا بعدها.',
      },
      {
        title: 'من غير حساب',
        body: 'افتح والعب على طول، واعمل حساب وقت ما تحب.',
      },
      {
        title: 'أسئلتك انت',
        body: 'اعمل باك أسئلة خاص بيك والعبه مع صحابك في اللمّة.',
      },
    ],
    outro: {
      title: 'يلا نلعب؟',
      body: 'نزّل لمّة وابدأ بجرعة النهارده.',
    },
    footer: { rights: '© 2026 لمّة' },
  },
  en: {
    title: 'Lamma: Trivia with Friends',
    description:
      'A trivia game in Egyptian Arabic: a fresh quiz every day on your own, and a whole party night with friends. No ads.',
    brand: 'Lamma',
    nav: { get: 'Get Lamma', switchLabel: 'العربية', switchLang: 'ar' },
    hero: {
      lines: ['Gather your friends.', 'The game is on us.'],
      body: 'Lamma is a trivia game made for Egyptian Arabic. A fresh quiz every day on your own, and a whole evening with friends around one table. Not a single ad.',
      markAlt: 'The Lamma mark: friends gathered around a question mark',
    },
    store: {
      lead: {
        app_store: 'Download on the',
        testflight: 'Try it on',
        play: 'Get it on',
      },
      name: {
        app_store: 'App Store',
        testflight: 'TestFlight',
        play: 'Google Play',
      },
      soonLead: 'Soon on',
      soonToast:
        'Coming to {store} very soon. Nour is fixing the last few things.',
      soonNote: 'The store builds are on their way. Very soon.',
    },
    demo: {
      title: 'Try a round right here',
      body: 'Three quick questions. Nour is watching.',
      hello: "Let's see what you've got.",
      progress: 'Question {n} of {total}',
      skip: 'Skip',
      right: 'Correct! Nicely done.',
      wrong: 'No, it is “{answer}”. It happens.',
      typedRight: 'Counted while you were still typing!',
      typedHint: 'It counts the moment you get it right. No button to press.',
      typedPlaceholder: 'Type your answer',
      trueLabel: 'True',
      falseLabel: 'False',
      score: '{n} out of {total}',
      perfect: 'A perfect round! You are ready for a party night.',
      rematch: 'Not bad. Rematch in the app?',
      again: 'Play again',
      get: 'Get Lamma',
      questions: [
        {
          prompt: 'Which is the longest river in Africa?',
          options: ['The Congo', 'The Nile', 'The Niger', 'The Zambezi'],
          answer: 1,
        },
        {
          prompt: 'True or false: cats sleep more than 12 hours a day.',
          answer: true,
          after: 'I can vouch for that.',
        },
        {
          prompt: 'Type the capital of Egypt',
          accept: ['Cairo', 'القاهرة', 'قاهرة'],
          shown: 'Cairo',
        },
      ],
    },
    doors: {
      title: 'Two doors. Pick one.',
      solo: {
        name: 'Solo',
        body: 'Today’s dose: a fresh quiz every day. Daily missions, a streak to keep alive, and a weekly league.',
        alt: 'Lamma’s home screen with today’s quiz and daily missions',
      },
      party: {
        name: 'Party',
        body: 'You are the host. Open a room, invite friends with a code, and everyone answers on their own phone.',
        alt: 'A Lamma room with its invite code and players waiting',
      },
    },
    party: {
      title: 'A party night, step by step',
      body: 'From the invite code to the crown.',
      steps: [
        {
          title: 'Invite with a code',
          body: 'Open a room and send the code, or a WhatsApp link. Nobody has to sign up.',
          screen: 'lobby',
          alt: 'A room showing its invite code and the invite button',
        },
        {
          title: 'Everyone answers on their phone',
          body: 'The question lands on every phone. Each player types an answer and picks what it is worth.',
          screen: 'party_answers',
          alt: 'Players’ answers to a party question',
        },
        {
          title: 'You are the judge',
          body: 'See every answer and rule on it yourself: right or wrong.',
          screen: 'party_judge',
          alt: 'The host marking each answer right or wrong',
        },
        {
          title: 'The final stakes',
          body: 'Before the last question everyone bets their points, and the table can still flip.',
          screen: 'party_stakes',
          alt: 'The stakes table before the final question',
        },
        {
          title: 'And the winner is…',
          body: 'A crown, XP, and a rematch one tap away.',
          screen: 'party_winner',
          alt: 'The winner screen with the final scores',
        },
      ],
    },
    formats: {
      title: 'Many ways to play',
      body: 'Type an answer and it counts the moment it is right. Choose, sort, put things in order, and find countries on a globe you spin with your finger.',
      chips: [
        { emoji: '2328', label: 'Type the answer' },
        { emoji: '2705', label: 'Multiple choice' },
        { emoji: '1f30d', label: 'Globe' },
        { emoji: '1f9e9', label: 'Crossword' },
        { emoji: '1f3af', label: 'Tap the picture' },
        { emoji: '26a1', label: 'Speed Run' },
        { emoji: '1f4a3', label: 'Minefield' },
        { emoji: '1f480', label: 'Sudden Death' },
      ],
      alts: [
        'A typed-answer question about a famous film line',
        'The globe game: tap the country',
        'The results screen with stars and points',
      ],
    },
    topics: {
      title: 'Topics you will love',
      body: 'More than {count} questions, in Egyptian Arabic, Modern Standard Arabic and English.',
      tiles: [
        { emoji: '1f3ac', label: 'Who said that line?', hue: 'ruby' },
        { emoji: '1f3b5', label: 'Who sings it?', hue: 'amethyst' },
        { emoji: '1f4ac', label: 'Finish the proverb', hue: 'emerald' },
        { emoji: '1f30d', label: 'Capitals and countries', hue: 'sapphire' },
        { emoji: '1f6a9', label: 'Flags of the world', hue: 'indigo' },
        { emoji: '1f3db', label: 'History of Egypt', hue: 'ember' },
        { emoji: '1f372', label: 'Egyptian food', hue: 'amber' },
        { emoji: '26bd', label: 'The Egyptian league', hue: 'emerald' },
        { emoji: '1f3ee', label: 'Ramadan series', hue: 'rose' },
        { emoji: '1fa90', label: 'Space and planets', hue: 'indigo' },
        { emoji: '1f4dc', label: 'Guess the year', hue: 'slate' },
        { emoji: '1f3ad', label: 'Films by emoji', hue: 'amethyst' },
        { emoji: '1f52c', label: 'Science made simple', hue: 'sapphire' },
        { emoji: '1f3fa', label: 'Ancient civilisations', hue: 'ember' },
      ],
    },
    nour: {
      title: 'Meet Nour',
      body: 'Lamma’s cat. Thrilled when you are right, sulky when you are not, and with you all the way. Tap a mood:',
      moods: [
        {
          mood: 'idle',
          label: 'Chill',
          line: 'Just whistling till you start.',
        },
        {
          mood: 'thinking',
          label: 'Thinking',
          line: 'Wait… I know this one, I swear.',
        },
        {
          mood: 'celebrate',
          label: 'You were right',
          line: 'Yes! That is the one.',
        },
        {
          mood: 'oops',
          label: 'You were wrong',
          line: 'Who wrote this question?!',
        },
        {
          mood: 'happy',
          label: '7-day streak',
          line: 'A whole week without missing a day. Shades on.',
        },
        {
          mood: 'cheer',
          label: 'You won',
          line: 'This trophy is ours. It stays at my place, though.',
        },
        { mood: 'wow', label: 'Reward', line: 'A whole chest? For me?' },
      ],
    },
    looks: {
      title: 'Two looks. Your call.',
      body: 'Classic or Blossom, light or dark. Try it here and the whole page follows:',
      classic: 'Classic',
      blossom: 'Blossom',
      alt: 'Lamma’s home screen in the look you picked',
    },
    promises: [
      {
        title: 'No ads',
        body: 'Not one. Not between questions, not after them.',
      },
      {
        title: 'No account needed',
        body: 'Open it and play. Sign up whenever you like.',
      },
      {
        title: 'Your own questions',
        body: 'Build a private pack of your own and play it with your friends.',
      },
    ],
    outro: {
      title: 'Shall we play?',
      body: 'Get Lamma and start with today’s quiz.',
    },
    footer: { rights: '© 2026 Lamma' },
  },
};
