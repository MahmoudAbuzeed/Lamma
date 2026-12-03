import { defineMessages } from '../translator';

/**
 * Transactional email copy. `{name}` is the recipient, `{url}` a page on the link host,
 * `{forgot}` the app's own label for its forgot-password link (`common.forgot_label`).
 *
 * `*.quip` is what Nour says under the banner, in the first person and in verbs: a
 * participle or a third-person line would have to pick a gender in Arabic, and the app
 * and the landing page do not agree on Nour's. Several quips are the app's own lines
 * (`nour*` in its l10n), so the email reads as the same cat.
 */
export const mail = defineMessages({
  'common.brand': {
    'ar-EG': 'لمّة',
    ar: 'لمّة',
    en: 'Lamma',
  },
  'common.nour_alt': {
    'ar-EG': 'نور من لمّة',
    ar: 'نور من لمّة',
    en: 'Nour from Lamma',
  },
  'common.made_by': {
    'ar-EG': 'معمول بـ 🧠 وقطة ماشية على الكيبورد · فريق لمّة',
    ar: 'صُنع بـ 🧠 وقطة تمشي على لوحة المفاتيح · فريق لمّة',
    en: 'Made with 🧠 and a cat on the keyboard · the Lamma team',
  },
  'common.rights': {
    'ar-EG': '© {year} لمّة',
    ar: '© {year} لمّة',
    en: '© {year} Lamma',
  },
  'common.open_app': {
    'ar-EG': 'افتح لمّة',
    ar: 'افتح لمّة',
    en: 'Open Lamma',
  },
  'common.copy_hint': {
    'ar-EG': 'دوس على الكود مطوّل عشان تنسخه',
    ar: 'اضغط مطوّلًا على الرمز لنسخه',
    en: 'Press and hold the code to copy it',
  },
  'common.code_expires': {
    'ar-EG': 'الكود صالح {minutes} دقايق، وبعدها بيتبخّر 💨',
    ar: 'الرمز صالح لمدة {minutes} دقائق، ثم يتبخّر 💨',
    en: 'The code is good for {minutes} minutes, then it vanishes 💨',
  },
  'common.keep_secret': {
    'ar-EG': 'متقولش الكود ده لحد. لا لحد بيقول إنه من لمّة، ولا حتى لقطة.',
    ar: 'لا تُطلع أحدًا على هذا الرمز. لا مَن يقول إنه من لمّة، ولا حتى قطة.',
    en: "Don't share this code with anyone. Not with someone who says they're from Lamma, not even with a cat.",
  },
  // The label of the link on the app's sign-in screen (`forgotPassword` in its l10n).
  'common.forgot_label': {
    'ar-EG': '«نسيت الباسورد؟»',
    ar: '«نسيت كلمة المرور؟»',
    en: '“Forgot your password?”',
  },
  'common.help': {
    'ar-EG': 'محتاج مساعدة؟ كلّمنا',
    ar: 'تحتاج مساعدة؟ تواصل معنا',
    en: 'Need a hand? Talk to us',
  },

  // The code leads the subject so it shows in the notification, and mail apps that spot
  // one-time codes (Gmail's copy chip, iOS AutoFill from Mail) find it there.
  'otp.subject': {
    'ar-EG': '🔐 {otp} هو كود التفعيل بتاعك في لمّة',
    ar: '🔐 {otp} هو رمز التحقق الخاص بك في لمّة',
    en: '🔐 {otp} is your Lamma verification code',
  },
  'otp.preheader': {
    'ar-EG': 'أهلًا {name}! اكتبه في لمّة خلال {minutes} دقايق.',
    ar: 'مرحبًا {name}! أدخله في لمّة خلال {minutes} دقائق.',
    en: 'Hey {name}! Type it into Lamma within {minutes} minutes.',
  },
  'otp.quip': {
    'ar-EG': 'فتحت الصندوق… طلع كودك! ✨',
    ar: 'فتحتُ الصندوق… فإذا به رمزك! ✨',
    en: 'I opened the chest… it was your code! ✨',
  },
  'otp.title': {
    'ar-EG': 'كود التفعيل وصل',
    ar: 'وصل رمز التحقق',
    en: 'Your code is here',
  },
  'otp.intro': {
    'ar-EG': 'أهلًا {name}! اكتب الكود ده في لمّة عشان تفعّل إيميلك.',
    ar: 'مرحبًا {name}! أدخل هذا الرمز في لمّة لتأكيد بريدك الإلكتروني.',
    en: 'Hey {name}! Type this code into Lamma to verify your email.',
  },
  'otp.code_label': {
    'ar-EG': 'كود التفعيل',
    ar: 'رمز التحقق',
    en: 'Verification code',
  },
  'otp.ignore': {
    'ar-EG': 'مش انت اللي طلبته؟ تجاهل الإيميل ده ومش هيحصل حاجة.',
    ar: 'لم تطلبه؟ تجاهل هذه الرسالة ولن يحدث شيء.',
    en: "Didn't ask for it? Ignore this email and nothing happens.",
  },
  'otp.text': {
    'ar-EG':
      'أهلًا {name}! كود التفعيل بتاعك في لمّة هو: {otp}. صالح لمدة {minutes} دقايق. متقولوش لحد.',
    ar: 'مرحبًا {name}! رمز التحقق الخاص بك في لمّة هو: {otp}. ينتهي خلال {minutes} دقائق. لا تُطلع عليه أحدًا.',
    en: 'Hey {name}! Your Lamma verification code is: {otp}. It expires in {minutes} minutes. Do not share it with anyone.',
  },

  'welcome.subject': {
    'ar-EG': '🎉 نوّرت لمّة!',
    ar: '🎉 أهلًا بك في لمّة',
    en: '🎉 Welcome to Lamma',
  },
  'welcome.preheader': {
    'ar-EG': 'حسابك جاهز يا {name}. أول جولة مستنياك.',
    ar: 'حسابك جاهز يا {name}. جولتك الأولى بانتظارك.',
    en: 'Your account is ready, {name}. Your first round is waiting.',
  },
  'welcome.quip': {
    'ar-EG': 'لاعب جديد؟ يا سلام! 🎉',
    ar: 'لاعب جديد؟ رائع! 🎉',
    en: 'A new player? Yay! 🎉',
  },
  'welcome.title': {
    'ar-EG': 'نوّرت يا {name}!',
    ar: 'أهلًا بك يا {name}!',
    en: "You're in, {name}!",
  },
  'welcome.intro': {
    'ar-EG': 'حسابك اتفعّل وكل حاجة جاهزة. دي تلات حاجات تبدأ بيهم:',
    ar: 'تم تفعيل حسابك وكل شيء جاهز. إليك ثلاثة أشياء تبدأ بها:',
    en: 'Your account is verified and everything is ready. Three things to start with:',
  },
  'welcome.step_daily': {
    'ar-EG': 'العب جرعة النهارده. فيه أسئلة جديدة كل يوم',
    ar: 'العب جرعة اليوم. هناك أسئلة جديدة كل يوم',
    en: "Play today's quiz. There is a fresh one every day",
  },
  'welcome.step_room': {
    'ar-EG': 'افتح روم ولِمّ صحابك بالصوت والفيديو',
    ar: 'افتح غرفة واجمع أصدقاءك بالصوت والفيديو',
    en: 'Open a room and gather your friends, with voice and video',
  },
  'welcome.step_pack': {
    'ar-EG': 'اعمل باك أسئلة خاص بيك والعبه معاهم',
    ar: 'أنشئ حزمة أسئلة خاصة بك والعبها معهم',
    en: 'Build a pack of your own questions and play it with them',
  },
  'welcome.no_ads': {
    'ar-EG': 'ومن غير ولا إعلان. أبدًا.',
    ar: 'وبلا أي إعلان. أبدًا.',
    en: 'And not a single ad. Ever.',
  },
  'welcome.ps': {
    'ar-EG': 'ملحوظة: ليه القطة قعدت على الكمبيوتر؟ عشان تراقب الماوس! 😂',
    ar: 'ملاحظة: لماذا جلست القطة على الحاسوب؟ لتراقب الفأرة! 😂',
    en: 'P.S. Why did the cat sit on the computer? To keep an eye on the mouse! 😂',
  },
  'welcome.text': {
    'ar-EG':
      'نوّرت لمّة يا {name}! حسابك اتفعّل. العب جرعة النهارده، افتح روم ولِمّ صحابك، أو اعمل باك أسئلة خاص بيك. ومن غير ولا إعلان: {url}',
    ar: 'أهلًا بك في لمّة يا {name}! تم تفعيل حسابك. العب جرعة اليوم، افتح غرفة واجمع أصدقاءك، أو أنشئ حزمة أسئلة خاصة بك. وبلا أي إعلان: {url}',
    en: "Welcome to Lamma, {name}! Your account is verified. Play today's quiz, open a room and gather your friends, or build a pack of your own questions. Not a single ad: {url}",
  },

  'reset.subject': {
    'ar-EG': '🔑 {code} هو كود تغيير الباسورد في لمّة',
    ar: '🔑 {code} هو رمز إعادة تعيين كلمة المرور في لمّة',
    en: '🔑 {code} is your Lamma password reset code',
  },
  'reset.preheader': {
    'ar-EG': 'أهلًا {name}! اكتبه في لمّة واختار باسورد جديد.',
    ar: 'مرحبًا {name}! أدخله في لمّة واختر كلمة مرور جديدة.',
    en: 'Hey {name}! Type it into Lamma and pick a new password.',
  },
  'reset.quip': {
    'ar-EG': 'بتحصل لأحسن الناس. حتى القطط بتنسى 🐈',
    ar: 'يحدث لأفضلنا. حتى القطط تنسى 🐈',
    en: 'Happens to the best of us. Even cats forget 🐈',
  },
  'reset.title': {
    'ar-EG': 'يلا نرجّعك لحسابك',
    ar: 'لنُعِدك إلى حسابك',
    en: "Let's get you back in",
  },
  'reset.intro': {
    'ar-EG': 'أهلًا {name}! اكتب الكود ده في لمّة واختار باسورد جديد.',
    ar: 'مرحبًا {name}! أدخل هذا الرمز في لمّة واختر كلمة مرور جديدة.',
    en: 'Hey {name}! Type this code into Lamma and pick a new password.',
  },
  'reset.code_label': {
    'ar-EG': 'كود تغيير الباسورد',
    ar: 'رمز إعادة التعيين',
    en: 'Reset code',
  },
  'reset.ignore': {
    'ar-EG': 'مش انت اللي طلبته؟ تجاهل الإيميل ده، والباسورد هيفضل زي ما هو.',
    ar: 'لم تطلبه؟ تجاهل هذه الرسالة، وستبقى كلمة مرورك كما هي.',
    en: "Didn't ask for it? Ignore this email and your password stays as it is.",
  },
  'reset.text': {
    'ar-EG':
      'أهلًا {name}! كود تغيير الباسورد في لمّة هو: {code}. صالح لمدة {minutes} دقايق. متقولوش لحد.',
    ar: 'مرحبًا {name}! رمز إعادة تعيين كلمة المرور في لمّة هو: {code}. ينتهي خلال {minutes} دقائق. لا تُطلع عليه أحدًا.',
    en: 'Hey {name}! Your Lamma password reset code is: {code}. It expires in {minutes} minutes. Do not share it with anyone.',
  },

  'changed.subject': {
    'ar-EG': '🔒 الباسورد بتاعك في لمّة اتغيّر',
    ar: '🔒 تم تغيير كلمة المرور الخاصة بك في لمّة',
    en: '🔒 Your Lamma password was changed',
  },
  'changed.preheader': {
    'ar-EG': '{name}، لو انت اللي غيّرته يبقى كله تمام.',
    ar: '{name}، إن كنت أنت من غيّرها فكل شيء على ما يرام.',
    en: "{name}, if that was you, you're all set.",
  },
  'changed.quip': {
    'ar-EG': 'باسورد جديد؟ شياكة 😎',
    ar: 'كلمة مرور جديدة؟ يا للأناقة 😎',
    en: 'New password? Looking sharp 😎',
  },
  'changed.title': {
    'ar-EG': 'الباسورد اتغيّر',
    ar: 'تم تغيير كلمة المرور',
    en: 'Password changed',
  },
  'changed.intro': {
    'ar-EG':
      'أهلًا {name}، الباسورد بتاع حسابك في لمّة اتغيّر دلوقتي. لو انت اللي غيّرته، كله تمام. ارجع كمّل لعب.',
    ar: 'مرحبًا {name}، تم تغيير كلمة المرور لحسابك في لمّة للتو. إن كنت أنت من غيّرها، فكل شيء على ما يرام. عُد إلى اللعب.',
    en: "Hi {name}, the password for your Lamma account was just changed. If that was you, you're all set. Go play.",
  },
  'changed.not_you': {
    'ar-EG': 'مش انت اللي غيّرته؟',
    ar: 'لم تغيّرها أنت؟',
    en: "Wasn't you?",
  },
  'changed.not_you_hint': {
    'ar-EG':
      'افتح لمّة، دوس {forgot} في شاشة تسجيل الدخول، واختار باسورد جديد حالًا.',
    ar: 'افتح لمّة، اضغط {forgot} في شاشة تسجيل الدخول، واختر كلمة مرور جديدة فورًا.',
    en: 'Open Lamma, tap {forgot} on the sign-in screen, and pick a new one right away.',
  },
  'changed.text': {
    'ar-EG':
      'أهلًا {name}، الباسورد بتاع حسابك في لمّة اتغيّر. لو مش انت اللي غيّرته: افتح لمّة، دوس {forgot} في شاشة تسجيل الدخول، واختار باسورد جديد حالًا. محتاج مساعدة؟ {url}',
    ar: 'مرحبًا {name}، تم تغيير كلمة المرور لحسابك في لمّة. إن لم تكن أنت من غيّرها: افتح لمّة، اضغط {forgot} في شاشة تسجيل الدخول، واختر كلمة مرور جديدة فورًا. تحتاج مساعدة؟ {url}',
    en: "Hi {name}, the password for your Lamma account was changed. If that wasn't you: open Lamma, tap {forgot} on the sign-in screen, and pick a new one right away. Need a hand? {url}",
  },

  'locked.subject': {
    'ar-EG': '🚨 حسابك في لمّة اتقفل {minutes} دقيقة',
    ar: '🚨 تم قفل حسابك في لمّة لمدة {minutes} دقيقة',
    en: '🚨 Your Lamma account is locked for {minutes} minutes',
  },
  'locked.preheader': {
    'ar-EG': '{name}، الباسورد اتكتب غلط {attempts} مرات ورا بعض.',
    ar: '{name}، أُدخلت كلمة المرور خطأً {attempts} مرات متتالية.',
    en: '{name}, the wrong password was entered {attempts} times in a row.',
  },
  'locked.quip': {
    'ar-EG': '{attempts} باسوردات غلط؟ محدش هيعدّي 😾',
    ar: '{attempts} كلمات مرور خاطئة؟ لن يمرّ أحد 😾',
    en: '{attempts} wrong passwords? Nobody gets past me 😾',
  },
  'locked.title': {
    'ar-EG': 'الحساب واخد بريك {minutes} دقيقة',
    ar: 'حسابك في استراحة لمدة {minutes} دقيقة',
    en: 'Your account is taking a {minutes}-minute break',
  },
  'locked.intro': {
    'ar-EG':
      'أهلًا {name}، الباسورد اتكتب غلط {attempts} مرات ورا بعض، فقفلنا الحساب {minutes} دقيقة عشان نحميه. بعدها بيفتح لوحده وتقدر تجرّب تاني.',
    ar: 'مرحبًا {name}، أُدخلت كلمة المرور خطأً {attempts} مرات متتالية، فقفلنا الحساب {minutes} دقيقة لحمايته. بعدها يُفتح تلقائيًا ويمكنك المحاولة من جديد.',
    en: 'Hi {name}, the wrong password was entered {attempts} times in a row, so we locked the account for {minutes} minutes to keep it safe. It unlocks by itself after that, and you can try again.',
  },
  'locked.forgot': {
    'ar-EG':
      'ناسي الباسورد ومش عايز تستنى؟ دوس {forgot} في شاشة تسجيل الدخول، والحساب يفتح أول ما تختار باسورد جديد.',
    ar: 'نسيت كلمة المرور ولا تريد الانتظار؟ اضغط {forgot} في شاشة تسجيل الدخول، وسيُفتح الحساب فور اختيار كلمة مرور جديدة.',
    en: "Forgot it and don't want to wait? Tap {forgot} on the sign-in screen, and the account opens as soon as you pick a new password.",
  },
  'locked.not_you': {
    'ar-EG': 'مش انت؟',
    ar: 'لست أنت؟',
    en: 'Not you?',
  },
  'locked.not_you_hint': {
    'ar-EG':
      'يبقى حد حاول يدخل حسابك وماعرفش. برضه الأحسن تغيّر الباسورد: افتح لمّة ودوس {forgot}.',
    ar: 'إذن حاول أحدهم الدخول إلى حسابك ولم ينجح. ومع ذلك يُستحسن تغيير كلمة المرور: افتح لمّة واضغط {forgot}.',
    en: 'Then someone tried to get into your account, and failed. It is still worth changing your password: open Lamma and tap {forgot}.',
  },
  'locked.text': {
    'ar-EG':
      'أهلًا {name}، حسابك في لمّة اتقفل {minutes} دقيقة بعد ما الباسورد اتكتب غلط {attempts} مرات ورا بعض، وبيفتح لوحده بعدها. لو مش انت، غيّر الباسورد: افتح لمّة ودوس {forgot}. محتاج مساعدة؟ {url}',
    ar: 'مرحبًا {name}، تم قفل حسابك في لمّة لمدة {minutes} دقيقة بعد إدخال كلمة المرور خطأً {attempts} مرات متتالية، وسيُفتح تلقائيًا بعدها. إن لم تكن أنت، غيّر كلمة المرور: افتح لمّة واضغط {forgot}. تحتاج مساعدة؟ {url}',
    en: 'Hi {name}, your Lamma account is locked for {minutes} minutes after the wrong password was entered {attempts} times in a row. It unlocks by itself after that. If that was not you, change your password: open Lamma and tap {forgot}. Need a hand? {url}',
  },

  'deleted.subject': {
    'ar-EG': '👋 حسابك في لمّة اتحذف',
    ar: '👋 تم حذف حسابك في لمّة',
    en: '👋 Your Lamma account has been deleted',
  },
  'deleted.preheader': {
    'ar-EG': '{name}، حسابك في لمّة اتحذف نهائيًا.',
    ar: '{name}، تم حذف حسابك في لمّة نهائيًا.',
    en: '{name}, your Lamma account has been permanently deleted.',
  },
  'deleted.quip': {
    'ar-EG': 'هتوحشني… 🥺',
    ar: 'سأشتاق إليك… 🥺',
    en: "I'll miss you… 🥺",
  },
  'deleted.title': {
    'ar-EG': 'حسابك اتحذف',
    ar: 'تم حذف حسابك',
    en: 'Your account is deleted',
  },
  'deleted.intro': {
    'ar-EG':
      'أهلًا {name}، حسابك وكل بياناتك اتحذفوا نهائيًا زي ما طلبت. زعلانين إنك مشيت 💛',
    ar: 'مرحبًا {name}، تم حذف حسابك وجميع بياناتك نهائيًا كما طلبت. يحزننا رحيلك 💛',
    en: "Hi {name}, your account and all its data have been permanently removed, as you asked. We're sad to see you go 💛",
  },
  'deleted.door': {
    'ar-EG': 'لو غيّرت رأيك في يوم، الباب مفتوح والأسئلة مستنياك.',
    ar: 'إن غيّرت رأيك يومًا، فالباب مفتوح والأسئلة بانتظارك.',
    en: 'If you ever change your mind, the door is open and the questions are waiting.',
  },
  'deleted.come_back': {
    'ar-EG': 'ارجع العب تاني',
    ar: 'عُد إلى اللعب',
    en: 'Come back and play',
  },
  'deleted.text': {
    'ar-EG':
      'أهلًا {name}، حسابك في لمّة وكل بياناتك اتحذفوا نهائيًا زي ما طلبت. لو غيّرت رأيك في يوم، الباب مفتوح: {url}',
    ar: 'مرحبًا {name}، تم حذف حسابك في لمّة وجميع بياناتك نهائيًا كما طلبت. إن غيّرت رأيك يومًا، فالباب مفتوح: {url}',
    en: 'Hi {name}, your Lamma account and all its data have been permanently removed, as you asked. If you ever change your mind, the door is open: {url}',
  },
});
