import { Locale } from '../i18n';

/** The one address the privacy, terms and support pages give for every request. */
export const LAMMA_SUPPORT_EMAIL = 'support@lamma.archeticto.com';

export const LEGAL_UPDATED = '2027-01-02';

/** What `DELETE /auth/account` requires in `confirmation` (`DeleteAccountDto`). */
export const DELETE_ACCOUNT_PHRASE = 'DELETE MY ACCOUNT';

export const LEGAL_PAGES = ['privacy', 'terms', 'support'] as const;
export type LegalPageKind = (typeof LEGAL_PAGES)[number];

/** Both Arabic locales read the Egyptian text. */
export type LegalLang = 'ar' | 'en';
export const legalLang = (locale: Locale): LegalLang =>
  locale === 'en' ? 'en' : 'ar';

/**
 * A paragraph, or a bulleted list when it is an array. Text is plain and
 * escaped when rendered; `**bold**`, `{email}`, `{phrase}`, `{tanzil}` (the
 * link the Quran text's licence asks for) and the page names `{privacy}`,
 * `{terms}`, `{support}` become markup after that.
 */
export type LegalBlock = string | readonly string[];

export interface LegalSection {
  id: string;
  heading: string;
  body: readonly LegalBlock[];
}

export interface LegalDoc {
  title: string;
  description: string;
  intro: readonly LegalBlock[];
  sections: readonly LegalSection[];
  /** A list of the sections under the intro, for the long pages. */
  contents?: boolean;
}

export interface LegalUi {
  updated: string;
  date: string;
  contents: string;
  contact: string;
  /** The other language's link, written in that language. */
  switchLabel: string;
  switchLang: string;
  pages: Record<LegalPageKind, string>;
}

export const LEGAL_UI: Record<LegalLang, LegalUi> = {
  ar: {
    updated: 'آخر تحديث:',
    date: '2 يناير 2027',
    contents: 'في الصفحة دي',
    contact: 'عندك سؤال أو محتاج مساعدة؟ ابعتلنا:',
    switchLabel: 'English',
    switchLang: 'en',
    pages: {
      privacy: 'سياسة الخصوصية',
      terms: 'شروط الاستخدام',
      support: 'المساعدة والدعم',
    },
  },
  en: {
    updated: 'Last updated:',
    date: '2 January 2027',
    contents: 'On this page',
    contact: 'A question, or need a hand? Write to us:',
    switchLabel: 'العربية',
    switchLang: 'ar-EG',
    pages: {
      privacy: 'Privacy policy',
      terms: 'Terms of use',
      support: 'Help and support',
    },
  },
};

const privacyAr: LegalDoc = {
  title: 'سياسة الخصوصية',
  description:
    'إيه البيانات اللي لمّة بتاخدها، وبتستخدمها في إيه، ومين بيساعدنا نشغّل اللعبة، وإزاي تمسح حسابك.',
  contents: true,
  intro: [
    'لمّة لعبة أسئلة وتحديات تلعبها لوحدك أو مع صحابك. الصفحة دي بتشرح ببساطة إيه البيانات اللي بناخدها لما تستخدم تطبيق لمّة ولينكاته، وبنستخدمها في إيه، ومين بيشوفها، وإزاي تمسحها. لما نقول «إحنا» أو «لمّة» نقصد فريق لمّة اللي بيشغّل التطبيق.',
  ],
  sections: [
    {
      id: 'summary',
      heading: 'الخلاصة',
      body: [
        [
          'مفيش إعلانات، ومش بنبيع بياناتك ولا بنأجّرها لحد.',
          'مش بنتتبّعك في تطبيقات أو مواقع شركات تانية.',
          'بناخد اللي اللعبة محتاجاه عشان تشتغل: حسابك، ولعبك، واللي بتعمله جوّه التطبيق.',
          'المكالمات الصوتية والفيديو مش بتتسجّل.',
          'تقدر تمسح حسابك من جوّه التطبيق في أي وقت.',
        ],
      ],
    },
    {
      id: 'account',
      heading: 'حسابك',
      body: [
        [
          '**لو عملت حساب بالإيميل:** إيميلك، واسمك اللي بيظهر، والباسورد (بنحفظه متشفّر بطريقة ما ترجعش، فإحنا نفسنا ما نقدرش نقراه)، واللغة اللي اخترتها. ولو حبيت تضيف: بلدك، واسم المستخدم، ونبذة عنك.',
          '**لو دخلت بحساب Apple أو Google:** رقم حسابك عندهم، والإيميل اللي بيبعتوه لنا (Apple ممكن تبعت إيميل مخفي بدل إيميلك الحقيقي)، واسمك. الباسورد بتاعك عندهم عمره ما بيوصلنا.',
          '**لو دخلت برقم موبايلك:** رقم الموبايل وبلده، والاسم اللي اخترته (أو اسم زي «لاعب 1234»)، ولغتك. وعشان نتأكد إن الرقم بتاعك بنبعتله كود في رسالة SMS أو رسالة واتساب. من غير إيميل ولا باسورد، ورقمك ما بيظهرش لأي لاعب تاني.',
          '**لو بتلعب كضيف:** بنعمل لك حساب ضيف على سيرفراتنا برقم عشوائي، والاسم اللي اخترته (أو اسم زي «ضيف 1234»)، ولغتك. من غير إيميل.',
          '**صورة البروفايل:** لو ضفت صورة، بتختارها من صورك أو بتصوّرها بالكاميرا، والتطبيق بيرفع الصورة دي بس، مش أي صور تانية. الصورة بتظهر للاعيبة التانيين.',
          'كمان بنسجّل إمتى عملت الحساب، وآخر مرة دخلت، وإمتى أكّدت إن سنك 13 سنة أو أكتر.',
        ],
      ],
    },
    {
      id: 'play',
      heading: 'لعبك واللي بتعمله في التطبيق',
      body: [
        [
          'الكويزات اللي لعبتها ونتايجك، وإجاباتك في الماتشات الحية وسرعتك فيها، والنقط والعملات والستريك والبادجات والدوريات والمهام اليومية، والمفضلة والتقييمات.',
          'الرومات اللي بتعملها أو بتدخلها وأساميها، والماتشات ونتايجها.',
          'صحابك، وطلبات الصداقة، واللي عملتلهم بلوك، ولينكات الدعوة اللي بتعملها.',
          'اللي بتعمله بنفسك: الكويزات والباكدجات والصور اللي بتحطها فيها، والكومنتات.',
          '**لو عملت باكدج لمناسبة حد:** اسمه وصوره اللي بتحطها في الباكدج بيشوفها إنت واللي معاك في الروم اللي بتلعبه بس. الباكدج ده ما بينفعش يتنشر، ولما تمسحه صوره بتتمسح معاه. حط صور حد موافق بس.',
          'البلاغات اللي بتبعتها. ولو بلّغت عن رسمة في «ارسم وخمّن»، الرسمة بتتحفظ مع البلاغ عشان فريقنا يراجعها.',
          '**لو بعت تحدّي لصاحبك:** أي حد يفتح اللينك بيشوف اسمك وصورتك ونتيجتك في الجولة دي، واللي يلعبه بتظهر نتيجته ليك وللي لعبوه. اللينك بيشتغل 24 ساعة.',
          '**لو خرجت من التطبيق والسؤال مفتوح:** التطبيق بيبلّغ السيرفر. في اللعب لوحدك، اللعبة دي بتتعلّم وما بتدخلش لوحة الشرف. في الماتش الحي، اللاعيبة التانيين والهوست ممكن يشوفوا إنك خرجت. ده عشان اللعب يفضل عادل، ومش بنقفل حساب حد بسببه لوحده.',
          'صحابك بيشوفوا إنت أونلاين ولا في روم ولا في ماتش.',
        ],
      ],
    },
    {
      id: 'voice',
      heading: 'الصوت والكاميرا والصور: بس لما تستخدمها',
      body: [
        [
          '**المكالمات الصوتية والفيديو في الرومات:** الصوت والصورة بيروحوا على الهوا للي معاك في الروم عن طريق خدمة المكالمات LiveKit. مش بنسجّل المكالمات.',
          '**الإشراف على الرومات:** محدش من فريقنا يقدر يشوف أو يسمع روم إلا لو حد بلّغ عنه. لو روم اتبلّغ عنه، حتى لو خاص، مشرف في لمّة ممكن يدخله من غير ما يظهر لحد، ويتفرّج ويسمع على الهوا (الصوت والصورة واللعب) لمدة 30 دقيقة بالكتير، أو لحد ما البلاغ يتقفل. ده مش تسجيل: مش بنحتفظ بالصوت ولا بالصورة. كل دخول زي ده بيتسجّل عندنا باسم اللي دخل.',
          '**الإجابة بالصوت:** التطبيق بيستخدم الأول خدمة التعرّف على الكلام اللي في موبايلك (بتاعة Apple أو Google، وممكن تبعت الصوت لسيرفراتهم حسب شروطهم). لو موبايلك مش بيفهم اللغة، التطبيق بيسجّل لحد 5 ثواني ويبعتهم لسيرفرنا، وسيرفرنا بيبعتهم لـ Microsoft Azure Speech عشان يحوّلهم لكلام مكتوب. مش بنحتفظ بالتسجيل.',
          '**إملاء الأسئلة بالصوت في محرر الكويز:** لحد 60 ثانية صوت، بيمشوا نفس الطريق، ومش بنحتفظ بيهم.',
          '**الإجابة بخط إيدك:** موبايلك بيحاول يقراها الأول. لو ما عرفش، صورة الكتابة بتروح لسيرفرنا، ومزوّد الذكاء الاصطناعي بتاعنا بيقراها. مش بنحتفظ بالصورة.',
          '**الصور اللي بترفعها** (للبروفايل أو للكويز): بتتحفظ في التخزين بتاعنا، وكل صورة بتعدّي على فحص أوتوماتيك بالذكاء الاصطناعي عشان نمنع الصور المسيئة.',
          '**الرومات اللي جنبك (البلوتوث):** موبايل اللي عمل الروم ممكن يبعت كود الروم بالبلوتوث للموبايلات اللي جنبه، وموبايلك يقدر يسمع الأكواد دي عشان تدخل من غير ما تكتب كود. اللي بيتبعت هو كود الروم بس، وتقدر توقفه من الروم، ومش بنستخدم البلوتوث عشان نعرف مكانك.',
          'التطبيق بيطلب إذن الميكروفون أو الكاميرا أو الصور بس لما تستخدم الحاجة اللي محتاجاه، وتقدر تقفل الإذن من إعدادات الموبايل.',
        ],
      ],
    },
    {
      id: 'notifications',
      heading: 'الإشعارات',
      body: [
        'لو سمحت بالإشعارات، بنحفظ رمز الإشعارات بتاع جهازك (من Firebase Cloud Messaging) ولغتك، عشان نبعتلك: دعوة من صاحبك، صاحبك فتح روم، اللعبة هتبدأ، طلب صداقة أو قبوله، الباكدج بتاعتك جهزت، أو الكويز اللي نشرته اتقبل أو اترفض. تقدر تقفلها من «الإعدادات» في التطبيق أو من إعدادات الموبايل، ولما تخرج من الحساب بنمسح الرمز.',
      ],
    },
    {
      id: 'usage',
      heading: 'بيانات الاستخدام والأعطال',
      body: [
        [
          '**تحليلات لمّة نفسها:** التطبيق بيبعت لسيرفرنا أحداث بسيطة، زي الشاشة اللي فتحتها، وإنك بدأت كويز أو غيّرت الشكل أو شاركت لينك دعوة، ومعاها رقم جلسة عشوائي، ومربوطة بحسابك (حتى لو ضيف). الأخطاء اللي بتحصل في التطبيق بتتبعت بنفس الطريقة: نوع الخطأ، ورسالة قصيرة، وكام سطر من مكانه في الكود.',
          '**Google Firebase Analytics:** بيوصله نفس الأحداث دي. إحنا مش بنديله رقم حسابك ولا اسمك ولا إيميلك. Firebase نفسه بيعرف معلومات عامة زي نوع الموبايل، ونسخة النظام، والمنطقة التقريبية من عنوان الإنترنت (IP).',
          '**Firebase Crashlytics:** لو التطبيق وقع، بيبعت تقرير بالعطل (اللي حصل، ونوع الموبايل، ونسخة النظام والتطبيق) عشان نصلّحه، من غير رقم حسابك.',
          'سيرفرنا كمان بيبلّغ عن أخطاءه لخدمة متابعة أخطاء (Sentry)، من غير بياناتك الشخصية.',
        ],
      ],
    },
    {
      id: 'security',
      heading: 'الأمان ومنع الإساءة',
      body: [
        [
          '**عنوان الإنترنت (IP):** بنستخدمه عشان نحدّد عدد الطلبات، وعدد الحسابات اللي تتعمل من نفس الشبكة في اليوم. في محاولات التسجيل بنحفظ نسخة متشفّرة (hash) من الـ IP، ومعاها الإيميل (أو نسخة متشفّرة من رقم الموبايل لو التسجيل بالرقم)، لمدة 30 يوم.',
          '**أكواد الموبايل:** عشان نحدّد عدد الأكواد اللي بتتبعت، بنعدّ الأكواد اللي اتطلبت لكل رقم ومن كل IP لمدة يوم، تحت نسخة متشفّرة من كل واحد فيهم، مش الرقم ولا الـ IP نفسه.',
          '**سجل الأمان:** بنسجّل التسجيل، والدخول، والخروج من كل الأجهزة، وتأكيد الإيميل، وقفل الحساب بعد محاولات غلط، ومسح الحساب، ومع كل واحدة الـ IP ومعلومات الجهاز أو البرنامج اللي بيبعتها التطبيق (user agent).',
          'سيرفراتنا بتحتفظ بسجلات فنية للطلبات (فيها الـ IP) عشان نشغّل الخدمة ونحميها.',
          'لما حساب بإيميل أو برقم موبايل يتمسح، بنحتفظ بنسخة متشفّرة بمفتاح سري من الإيميل أو من الرقم (مش الإيميل ولا الرقم نفسه) ومن آخر IP، عشان محدش يمسح حسابه ويعمل واحد جديد ياخد بيه تاني حاجة بتتدي مرة واحدة للشخص.',
          '**التحذيرات والحظر:** لو فريق الإشراف بعتلك تحذير، بنحتفظ بيه (السبب، والوقت، والروم لو كان في روم) في حسابك. ولو حساب اتحظر، بنحتفظ بنسخة متشفّرة بمفتاح سري من الإيميل ورقم الموبايل وحساب Google أو Apple اللي بيدخل بيهم، طول ما الحظر قايم، عشان ما يتعملش بيهم حساب جديد. لما الحظر يتشال، النسخ دي بتتمسح.',
        ],
      ],
    },
    {
      id: 'email',
      heading: 'الإيميلات',
      body: [
        'بنبعت إيميلات عن حسابك بس: كود التسجيل، والترحيب، وكود تغيير الباسورد، وإن الباسورد اتغيّر، وإن الحساب اتقفل مؤقتًا، وإن الحساب اتمسح. مفيش إيميلات دعاية. بنبعتها عن طريق Resend، ولو مش متاح عن طريق Amazon SES.',
      ],
    },
    {
      id: 'sign-in-code',
      heading: 'رسالة كود الدخول',
      body: [
        'لو بتدخل برقم موبايلك، بنبعت كود الدخول للرقم في رسالة SMS عن طريق Twilio، أو في رسالة واتساب عن طريق منصة واتساب للأعمال من Meta. اللي بيوصّل الرسالة منهم بيوصله رقمك ونص الرسالة اللي فيه الكود عشان يوصّلها، ورسالة الـ SMS بتعدّي كمان على شركة المحمول بتاعتك. مش بنبعت أي حاجة تانية على رقمك: لا دعاية ولا تذكير.',
      ],
    },
    {
      id: 'payments',
      heading: 'الدفع',
      body: [
        'لمّة مش بتبيع حاجة جوّه التطبيق دلوقتي. لما نفتح خطط مدفوعة، الدفع هيكون عن طريق App Store أو Google Play بس، وبنستخدم RevenueCat عشان نتأكد من الشراء ونربطه بحسابك. هيوصلنا المنتج اللي اشتريته وسعره وسجل العملية من المتجر، وعمرنا ما هنشوف بيانات كارتك. سجلات الشراء بنحتفظ بيها عشان الحسابات والقانون.',
      ],
    },
    {
      id: 'use',
      heading: 'بنستخدم البيانات دي في إيه',
      body: [
        [
          'عشان اللعبة تشتغل: حسابك، واللعب، والرومات، والصحاب، ولوحات الشرف، والدوريات.',
          'عشان اللعب يفضل عادل وآمن: نمنع الغش والسبام، ونفحص الصور، ونراجع البلاغات والكويزات المنشورة.',
          'عشان نبعتلك الإيميلات والإشعارات اللي تخص حسابك ولعبك.',
          'عشان نفهم إيه اللي شغال وإيه اللي محتاج يتحسّن، ونصلّح الأعطال.',
          'مش بنستخدمها في إعلانات، ومش بنعمل منها ملف عنك عشان نبيعه أو نستهدفك بإعلانات.',
        ],
      ],
    },
    {
      id: 'ai',
      heading: 'الذكاء الاصطناعي',
      body: [
        'شوية حاجات في لمّة بتستخدم نماذج Claude من شركة Anthropic:',
        [
          'كتابة مسودة كويز من نص أو صورة أو ملف إنت بتديهولنا، واقتراح إجابات تانية مقبولة وتلميحات.',
          'مراجعة أولى للكويز اللي بتنشره للكل، قبل ما فريقنا يراجعه.',
          'فحص الصور اللي بتترفع.',
          'قراية الإجابة المكتوبة بخط الإيد.',
          'الحكم على إجابة اعترضت عليها (بنبعت إجابتك والسؤال).',
          'ملخص لطيف للماتش بعد ما يخلص (بنبعت أسامي اللاعيبة ونقطهم).',
          'ترتيب البلاغات عن الكويزات (بنبعت سبب البلاغ وتفاصيله والكويز).',
        ],
        'البيانات دي بتروح لـ Anthropic عشان ترد علينا بس، وحسب شروطها للشركات مش بتستخدمها في تدريب نماذجها. ولو الذكاء الاصطناعي مقفول، الحاجات دي بتقف.',
      ],
    },
    {
      id: 'sharing',
      heading: 'مين بيشوف بياناتك',
      body: [
        [
          '**اللاعيبة التانيين:** اسمك اللي بيظهر، واسم المستخدم، وصورتك، والنبذة، وبلدك، والكويزات اللي نشرتها، وكومنتاتك، ونقطك في لوحات الشرف والدوريات، وإجاباتك ونتايجك في الماتشات اللي بتلعبوها سوا. ولو بعت لينك دعوة، اللي يفتحه هيشوف اسمك واسم الروم.',
          '**فريق لمّة:** المسؤولين عندنا بيشوفوا اللي محتاجينه عشان يراجعوا البلاغات والكويزات المنشورة ويحلّوا مشاكل الحسابات. ولو روم اتبلّغ عنه بس، فريق الإشراف ممكن يدخله من غير ما يظهر، ويشوف ويسمع اللي بيحصل فيه على الهوا (شوف «الصوت والكاميرا والصور» فوق).',
          '**لو القانون طلب:** ممكن نشارك بيانات لو ده مطلوب قانونًا، أو عشان نحمي حد من أذى حقيقي.',
        ],
        'والشركات اللي بتساعدنا نشغّل لمّة، وبتستخدم البيانات عشان تقدّملنا الخدمة بس:',
        [
          '**Amazon Web Services (AWS):** السيرفرات، وقاعدة البيانات، وتخزين الصور، والنسخ الاحتياطية، وإيميلات احتياطية (Amazon SES).',
          '**Resend:** إرسال الإيميلات.',
          '**Twilio (رسايل SMS):** توصيل كود الدخول لرقم موبايلك في رسالة SMS، لو بتدخل بالرقم.',
          '**Meta (واتساب):** توصيل كود الدخول لرقم موبايلك على واتساب، لو الكود بيتبعت هناك.',
          '**Google Firebase:** التحليلات، وتقارير الأعطال، والإشعارات.',
          '**LiveKit:** المكالمات الصوتية والفيديو.',
          '**Microsoft Azure Speech:** تحويل الصوت لكلام مكتوب.',
          '**Anthropic:** مميزات الذكاء الاصطناعي.',
          '**Sentry:** تقارير أخطاء السيرفر.',
          '**Apple وGoogle:** الدخول بحساباتهم، والدفع عن طريق متاجرهم مع RevenueCat لما نفتح الخطط المدفوعة.',
        ],
        'غير كده، مش بنشارك ولا بنبيع بياناتك لحد: لا شبكات إعلانات ولا تجّار بيانات.',
      ],
    },
    {
      id: 'where',
      heading: 'بياناتك متخزّنة فين',
      body: [
        'سيرفراتنا وقاعدة البيانات وتخزين الصور على AWS في فرانكفورت بألمانيا. بعض الشركات اللي فوق بتشغّل البيانات في بلاد تانية، منها الولايات المتحدة.',
      ],
    },
    {
      id: 'retention',
      heading: 'بنحتفظ بيها قد إيه',
      body: [
        [
          'حسابك وكل اللي عملته: طول ما الحساب موجود.',
          'حساب الضيف بيفضل على سيرفراتنا لحد ما يتمسح. الخروج منه مش بيمسحه، بس بيضيع منك (شوف «امسح حسابك» تحت).',
          'محاولات التسجيل: 30 يوم.',
          'كود الدخول بالموبايل: 10 دقايق. وعدد الأكواد اللي اتبعتت لرقم: يوم.',
          'النسخ الاحتياطية من قاعدة البيانات: بتتعمل كل ليلة، وبتتمسح لوحدها بعد 35 يوم.',
          'سجل الأمان وأحداث الاستخدام: بنحتفظ بيها عشان نحمي الخدمة ونفهمها، وبتفضل بعد مسح الحساب من غير ما تكون مربوطة بحساب موجود.',
          'سجلات الشراء: قد ما الحسابات والقانون محتاجين.',
          'النسخة المتشفّرة من الإيميل أو رقم الموبايل بعد مسح الحساب: بنحتفظ بيها للسبب اللي في «الأمان ومنع الإساءة».',
        ],
      ],
    },
    {
      id: 'delete',
      heading: 'امسح حسابك',
      body: [
        [
          '**من التطبيق:** افتح تبويب «أنا»، ودوس على «الإعدادات»، وبعدين «امسح الحساب»، واكتب {phrase} وأكّد. الحساب بيتمسح على طول، ولو الحساب بإيميل بيوصلك إيميل بكده.',
          '**اللي بيتمسح:** الحساب والبروفايل، وصحابك وطلبات الصداقة، والكويزات والباكدجات اللي عملتها (حتى المنشورة للكل)، والكومنتات والتقييمات والمفضلة، والرومات اللي إنت الهوست بتاعها، وإجاباتك في الماتشات، ونقطك وبادجاتك والستريك، والأجهزة المسجّلة للإشعارات.',
          '**اللي بيفضل:** نتايج لعبك لوحدك بتفضل في إحصائيات الكويز من غير اسمك، وملخصات الماتشات اللي لعبتها مع غيرك بتفضل عند اللي لعبوها، واللي مكتوب في «بنحتفظ بيها قد إيه».',
          'الصور اللي رفعتها بتختفي من التطبيق مع الحساب. لو عايز تتأكد إن ملفاتها اتمسحت من التخزين كمان، ابعتلنا على {email} وهنمسحها.',
          'لو عندك اشتراك من App Store أو Google Play، الغيه من المتجر الأول: مسح الحساب مش بيوقف الدفع.',
          '**لو بتلعب كضيف:** مفيش زرار مسح للضيف. اعمل حساب من «احفظ تقدّمك» في تبويب «أنا» (كل اللي كسبته بيفضل معاك)، وبعدين امسحه من «الإعدادات».',
          '**مش قادر تفتح التطبيق؟** ابعتلنا على {email} من الإيميل اللي عامل بيه الحساب، أو قول لنا رقم الموبايل اللي بتدخل بيه، وهنمسحه بعد ما نتأكد إنه بتاعك.',
        ],
      ],
    },
    {
      id: 'rights',
      heading: 'حقوقك واختياراتك',
      body: [
        [
          'تقدر تشوف بروفايلك وتعدّله وتشيل صورتك من التطبيق، وتقفل الإشعارات، وتقفل أذونات الميكروفون والكاميرا والصور من الموبايل، وتمسح حسابك.',
          'عايز نسخة من بياناتك، أو تصحّح حاجة، أو عندك اعتراض على حاجة بنعملها؟ ابعتلنا على {email}، وهنرد عليك في خلال 30 يوم. ممكن نطلب منك تأكّد إن الحساب بتاعك.',
          'حسب البلد اللي عايش فيها، ممكن يكون ليك حقوق زيادة، منها إنك تشتكي لجهة حماية البيانات عندك.',
        ],
      ],
    },
    {
      id: 'children',
      heading: 'الأطفال',
      body: [
        'لمّة للي عندهم 13 سنة أو أكتر، والتطبيق بيطلب منك تأكّد سنك قبل ما تبدأ. لمّة مش موجّهة للأطفال اللي أقل من 13 سنة، ولو عرفنا إن طفل أقل من 13 عامل حساب هنمسحه. لو إنت أب أو أم وعرفت إن ابنك أو بنتك عاملين حساب، ابعتلنا على {email}.',
      ],
    },
    {
      id: 'protection',
      heading: 'حماية بياناتك',
      body: [
        'الاتصال بين التطبيق وسيرفراتنا متشفّر (HTTPS)، والباسوردات متشفّرة بطريقة ما ترجعش، ومفاتيح الدخول على موبايلك متخزّنة في المكان الآمن بتاع النظام، والوصول للبيانات عندنا محدود. مفيش نظام مضمون 100%، فلو لاحظت حاجة غريبة في حسابك قولّنا على طول.',
      ],
    },
    {
      id: 'changes',
      heading: 'لو غيّرنا السياسة دي',
      body: [
        'هنحدّث تاريخ «آخر تحديث» اللي فوق، ولو التغيير كبير هنقولّك في التطبيق أو بالإيميل قبل ما يبدأ.',
      ],
    },
    {
      id: 'contact',
      heading: 'كلّمنا',
      body: ['أي سؤال عن خصوصيتك أو بياناتك: {email}.'],
    },
  ],
};

const privacyEn: LegalDoc = {
  title: 'Privacy policy',
  description:
    'What Lamma collects, what it is used for, who helps us run the game, and how to delete your account.',
  contents: true,
  intro: [
    'Lamma (لمّة) is a trivia and challenge game you play alone or with friends. This page explains in plain words what we collect when you use the Lamma app and its links, what we use it for, who sees it, and how to delete it. "We" and "Lamma" mean the Lamma team that runs the app.',
  ],
  sections: [
    {
      id: 'summary',
      heading: 'The short version',
      body: [
        [
          'No ads, and we never sell or rent your data.',
          "We don't track you across other companies' apps or websites.",
          'We collect what the game needs to work: your account, your games and what you make in the app.',
          'Voice and video calls are not recorded.',
          'You can delete your account from inside the app at any time.',
        ],
      ],
    },
    {
      id: 'account',
      heading: 'Your account',
      body: [
        [
          "**If you sign up with email:** your email address, the name others see, your password (stored only as a one-way hash, so even we can't read it) and the language you pick. If you add them: your country, a username and a short bio.",
          '**If you sign in with Apple or Google:** your account id with them, the email address they share with us (Apple may share a private relay address instead of your real one) and your name. We never receive your Apple or Google password.',
          '**If you sign in with your phone number:** your mobile number and its country, the name you choose (or one like "Player 1234") and your language. To check the number is yours we send it a code in a text message (SMS) or a WhatsApp message. No email and no password, and other players never see your number.',
          '**If you play as a guest:** we create a guest account on our servers with a random id, the name you choose (or one like "Guest 1234") and your language. No email.',
          '**Profile picture:** if you add one, you pick it from your photos or take it with the camera, and the app uploads only that picture. Other players can see it.',
          'We also note when the account was created, when you last signed in, and when you confirmed you are 13 or older.',
        ],
      ],
    },
    {
      id: 'play',
      heading: 'What you do in the game',
      body: [
        [
          'The quizzes you play and your scores, your answers in live matches and how fast you gave them, XP, coins, streaks, badges, leagues, daily missions, favourites and ratings.',
          'The rooms you host or join and their names, and matches with their results.',
          "Your friends, friend requests, the people you've blocked and the invite links you create.",
          'What you make yourself: quizzes, packs and the pictures in them, and comments.',
          "**If you make a pack for someone's occasion:** the name and the pictures of them that you put in it are seen only by you and by the people in the room that plays it. That pack can't be published, and its pictures are deleted when you delete it. Use only pictures of someone who is fine with it.",
          'The reports you send. If you report a drawing in Draw and guess, the drawing is kept with the report so our team can review it.',
          '**If you send a friend a dare:** whoever opens the link sees your name, picture and score in that round, and the score of anyone who plays it is shown to you and to the others who played. The link works for 24 hours.',
          "**Leaving the app while a question is open:** the app tells our server. In solo play, that play is marked and kept off the leaderboard. In a live match, the other players and the host may see that you left. It's there to keep games fair, and we never close an account on that signal alone.",
          "Your friends can see whether you're online, in a room or in a match.",
        ],
      ],
    },
    {
      id: 'voice',
      heading: 'Voice, camera and pictures: only when you use them',
      body: [
        [
          '**Voice and video calls in rooms:** audio and video travel live to the people in the room through our call provider, LiveKit. We do not record calls.',
          '**Room moderation:** nobody on our team can see or hear a room unless someone reports it. When a room is reported, private rooms included, a Lamma moderator may join it without being shown to anyone, and watch and listen live (voice, video and the game) for up to 30 minutes, or until the report is closed. Nothing is recorded: we keep no audio or video. Each such visit is logged on our side under the name of the moderator.',
          "**Spoken answers:** the app first uses your phone's own speech recognition (Apple's or Google's, which may send the audio to their servers under their terms). If your phone can't recognise the language, the app records up to 5 seconds and sends it to our server, which passes it to Microsoft Azure Speech to turn it into text. We don't keep the recording.",
          "**Dictating questions in the quiz editor:** up to 60 seconds of audio take the same route, and we don't keep them.",
          "**Handwritten answers:** your phone tries to read them first. If it can't, the picture of the writing goes to our server and our AI provider reads it. We don't keep the picture.",
          '**Pictures you upload** (for your profile or a quiz) are kept in our storage, and every uploaded picture is checked automatically by AI to keep out offensive images.',
          "**Rooms near you (Bluetooth):** the phone of whoever made a room can broadcast the room's code over Bluetooth to phones nearby, and your phone can listen for such codes so you can join without typing one. The broadcast holds only the room's code, you can turn it off in the room, and we do not use Bluetooth to know where you are.",
          'The app asks for the microphone, camera or photos only when you use a feature that needs them, and you can turn that access off in your phone settings.',
        ],
      ],
    },
    {
      id: 'notifications',
      heading: 'Notifications',
      body: [
        "If you allow notifications, we store your device's push token (from Firebase Cloud Messaging) and your language so we can tell you about: an invite from a friend, a friend opening a room, a game about to start, a friend request or its acceptance, your pack being ready, or a quiz you published being approved or declined. You can turn them off in the app's Settings or in your phone settings, and we delete the token when you log out.",
      ],
    },
    {
      id: 'usage',
      heading: 'Usage and crash data',
      body: [
        [
          "**Lamma's own analytics:** the app sends our server simple events, such as the screen you opened, starting a quiz, changing the app's look or sharing an invite, with a random session id, linked to your account (guests included). Errors in the app are sent the same way: the error type, a short message and a few lines showing where it happened.",
          '**Google Firebase Analytics** receives the same events. We do not give it your account id, name or email. Firebase itself learns general information such as your phone model, system version and approximate region from your IP address.',
          '**Firebase Crashlytics:** if the app crashes, it sends a crash report (what happened, phone model, system and app version) so we can fix it, without your account id.',
          'Our server also reports its own errors to an error-monitoring service (Sentry), without your personal details.',
        ],
      ],
    },
    {
      id: 'security',
      heading: 'Security and abuse prevention',
      body: [
        [
          '**IP address:** we use it to limit how many requests come in and how many accounts are created from one network each day. For sign-up attempts we keep a scrambled (hashed) form of the IP address together with the email address (or, for a sign-up with a phone number, a hashed form of the number) for 30 days.',
          '**Phone codes:** to limit how many codes are sent, we count the codes asked for per phone number and per IP address for a day, under a hashed form of each, not the number or the address itself.',
          '**Security log:** we record sign-ups, sign-ins, logging out everywhere, email confirmations, lockouts after wrong passwords and account deletions, each with the IP address and the device or browser details the app sends (the user agent).',
          'Our servers keep technical request logs (which include IP addresses) to run and protect the service.',
          "When an account with an email address or a phone number is deleted, we keep a keyed hash of the address or the number (not the address or the number itself) and of the last IP address, so that deleting an account and signing up again can't claim twice something given once per person.",
          '**Warnings and blocks:** if our moderation team warns you, we keep the warning (the reason, the time and the room, if any) on your account. If an account is blocked, we keep a keyed hash of the email address, phone number and Google or Apple account it signs in with for as long as the block lasts, so no new account can be made with them. The hashes are deleted when the block is lifted.',
        ],
      ],
    },
    {
      id: 'email',
      heading: 'Email',
      body: [
        "We only email you about your account: the sign-up code, a welcome, a password reset code, a password-changed notice, a temporary lock notice and an account-deleted notice. No marketing email. We send them through Resend, or Amazon SES when Resend isn't available.",
      ],
    },
    {
      id: 'sign-in-code',
      heading: 'The sign-in code message',
      body: [
        "If you sign in with your phone number, we send the sign-in code to it in a text message (SMS) through Twilio, or in a WhatsApp message through Meta's WhatsApp Business Platform. Whichever of them delivers the message receives your number and the message with the code in order to deliver it, and a text message also passes through your mobile operator. We send nothing else to your number: no marketing and no reminders.",
      ],
    },
    {
      id: 'payments',
      heading: 'Payments',
      body: [
        "Lamma sells nothing in the app today. When we open paid plans, payment will go only through the App Store or Google Play, and we use RevenueCat to confirm purchases and link them to your account. We receive the product you bought, its price and the store's transaction record; we never see your card details. We keep purchase records as accounting and the law require.",
      ],
    },
    {
      id: 'use',
      heading: 'What we use it for',
      body: [
        [
          'To run the game: your account, play, rooms, friends, leaderboards and leagues.',
          'To keep it fair and safe: stopping cheating and spam, checking pictures, and reviewing reports and published quizzes.',
          'To send you the emails and notifications about your account and your games.',
          'To understand what works and what needs improving, and to fix crashes.',
          "We don't use it for ads, and we don't build a profile of you to sell or to target you with ads.",
        ],
      ],
    },
    {
      id: 'ai',
      heading: 'AI features',
      body: [
        "Some features of Lamma use Anthropic's Claude models:",
        [
          'Drafting a quiz from text, a photo or a document you give us, and suggesting other accepted answers and hints.',
          'A first check of a quiz you publish for everyone, before our team reviews it.',
          'Checking uploaded pictures.',
          'Reading handwritten answers.',
          'Judging an answer you dispute (we send your answer and the question).',
          "A short, friendly recap after a match (we send the players' names and scores).",
          'Sorting reports about quizzes (we send the report reason, its details and the quiz).',
        ],
        "This data goes to Anthropic only so it can answer us, and under its commercial terms it isn't used to train its models. When AI is switched off, these features pause.",
      ],
    },
    {
      id: 'sharing',
      heading: 'Who sees your data',
      body: [
        [
          '**Other players:** your display name, username, picture, bio, country, the quizzes you publish, your comments, your scores on leaderboards and in leagues, and your answers and results in the matches you play together. If you send an invite link, whoever opens it sees your name and the room name.',
          '**The Lamma team:** our admins see what they need to review reports and published quizzes and to solve account problems. Only when a room is reported, our moderation team may join it without being shown and see and hear what happens in it live (see "Voice, camera and pictures" above).',
          '**When the law requires it:** we may share data when legally required, or to protect someone from real harm.',
        ],
        'And the companies that help us run Lamma, which use the data only to provide their service to us:',
        [
          '**Amazon Web Services (AWS):** servers, database, picture storage, backups and backup email sending (Amazon SES).',
          '**Resend:** sending email.',
          '**Twilio (text messages):** delivering the sign-in code to your phone number by SMS, if you sign in with one.',
          '**Meta (WhatsApp):** delivering the sign-in code to your phone number on WhatsApp, when the code is sent there.',
          '**Google Firebase:** analytics, crash reports and notifications.',
          '**LiveKit:** voice and video calls.',
          '**Microsoft Azure Speech:** turning speech into text.',
          '**Anthropic:** AI features.',
          '**Sentry:** server error reports.',
          '**Apple and Google:** signing in with their accounts, and payment through their stores with RevenueCat once paid plans open.',
        ],
        'Beyond that, we do not share or sell your data to anyone: no ad networks and no data brokers.',
      ],
    },
    {
      id: 'where',
      heading: 'Where your data is stored',
      body: [
        'Our servers, database and picture storage are on AWS in Frankfurt, Germany. Some of the providers above process data in other countries, including the United States.',
      ],
    },
    {
      id: 'retention',
      heading: 'How long we keep it',
      body: [
        [
          'Your account and everything you made: for as long as the account exists.',
          'A guest account stays on our servers until it is deleted. Logging out of it does not delete it; you only lose access to it (see "Deleting your account" below).',
          'Sign-up attempts: 30 days.',
          'A phone sign-in code: 10 minutes. The count of codes sent to a number: one day.',
          'Database backups: made nightly and deleted automatically after 35 days.',
          'The security log and usage events: kept to protect and understand the service, and they remain after an account is deleted without being linked to an existing account.',
          'Purchase records: as long as accounting and the law require.',
          'The hashed email or phone number after an account is deleted: kept for the reason given under "Security and abuse prevention".',
        ],
      ],
    },
    {
      id: 'delete',
      heading: 'Deleting your account',
      body: [
        [
          '**In the app:** open the Me tab, tap Settings, then Delete account, type {phrase} and confirm. The account is deleted right away and, if it has an email address, you get an email saying so.',
          '**What is deleted:** the account and profile, your friends and friend requests, the quizzes and packs you made (including published ones), your comments, ratings and favourites, the rooms you host, your answers in matches, your XP, badges and streaks, and the devices registered for notifications.',
          '**What stays:** your solo play results stay in quiz statistics without your name, recaps of matches you played with others stay with the people who played them, and what is listed under "How long we keep it".',
          'The pictures you uploaded disappear from the app with the account. If you want to be sure their files are erased from our storage too, write to {email} and we will erase them.',
          "If you have a subscription through the App Store or Google Play, cancel it in the store first: deleting the account doesn't stop the store from charging you.",
          '**If you play as a guest:** there is no delete button for guests. Create an account from "Save your progress" on the Me tab (everything you\'ve earned carries over), then delete it from Settings.',
          "**Can't open the app?** Write to {email} from the email address on the account, or tell us the phone number you sign in with, and we will delete it once we have confirmed it is yours.",
        ],
      ],
    },
    {
      id: 'rights',
      heading: 'Your choices and rights',
      body: [
        [
          'You can see and edit your profile and remove your picture in the app, turn off notifications, turn off microphone, camera and photo access in your phone settings, and delete your account.',
          'Want a copy of your data, a correction, or to object to something we do? Write to {email} and we will answer within 30 days. We may ask you to confirm the account is yours.',
          'Depending on where you live, you may have further rights, including complaining to your data protection authority.',
        ],
      ],
    },
    {
      id: 'children',
      heading: 'Children',
      body: [
        'Lamma is for people aged 13 and over, and the app asks you to confirm your age before you start. Lamma is not directed at children under 13, and if we learn that a child under 13 has an account, we will delete it. If you are a parent and find your child has an account, write to {email}.',
      ],
    },
    {
      id: 'protection',
      heading: 'Keeping your data safe',
      body: [
        "Traffic between the app and our servers is encrypted (HTTPS), passwords are stored as one-way hashes, the sign-in keys on your phone are kept in the system's secure storage, and access to data on our side is limited. No system is perfectly secure, so if you notice anything odd on your account, tell us straight away.",
      ],
    },
    {
      id: 'changes',
      heading: 'Changes to this policy',
      body: [
        'We will update the "Last updated" date above, and for important changes we will tell you in the app or by email before they take effect.',
      ],
    },
    {
      id: 'contact',
      heading: 'Contact us',
      body: ['Any question about your privacy or your data: {email}.'],
    },
  ],
};

const termsAr: LegalDoc = {
  title: 'شروط الاستخدام',
  description: 'القواعد اللي بنلعب بيها كلنا في لمّة.',
  contents: true,
  intro: [
    'أهلًا بيك في لمّة. الشروط دي هي الاتفاق بينك وبين لمّة لما تستخدم التطبيق أو لينكاته. لو استخدمت لمّة يبقى إنت موافق عليها، ولو مش موافق ما تستخدمهاش. واقرا كمان {privacy}.',
  ],
  sections: [
    {
      id: 'who',
      heading: 'مين يقدر يلعب',
      body: [
        [
          'لازم يكون عندك 13 سنة أو أكتر.',
          'لو سنك أقل من سن الرشد في بلدك، لازم حد من أهلك يكون موافق على الشروط دي.',
          'لو قفلنا حسابك قبل كده بسبب مخالفة، ما تعملش حساب جديد من غير إذننا.',
        ],
      ],
    },
    {
      id: 'account',
      heading: 'حسابك',
      body: [
        [
          'خلّي بياناتك صح، وخلّي الباسورد سر. إنت مسؤول عن اللي بيحصل من حسابك.',
          'الحساب لشخص واحد. ما تبيعوش وما تدّيهوش لحد.',
          'حساب الضيف مربوط بالموبايل اللي بتلعب عليه: لو خرجت منه أو الموبايل ضاع، تقدّمك هيضيع. اعمل حساب عشان تحتفظ بيه.',
          'اسمك واسم المستخدم وصورتك لازم يمشوا على القواعد اللي تحت.',
        ],
      ],
    },
    {
      id: 'rules',
      heading: 'قواعد اللعب',
      body: [
        'لمّة معمولة عشان الناس تتلمّ وتنبسط. في الأسامي والصور والكومنتات والكويزات والباكدجات والرومات والمكالمات، ممنوع:',
        [
          'المضايقة أو التهديد أو التنمّر أو التحريض على الكره أو العنف.',
          'المحتوى الجنسي أو العنيف أو المقرف.',
          'نشر بيانات حد الشخصية (رقمه، عنوانه، صوره) من غير إذنه.',
          'رفع حاجة مش من حقك تنشرها، زي صور أو أسئلة ليها حقوق ملكية.',
          'الغش: بوتات أو سكريبتات، أو تعديل التطبيق، أو حسابات كتير عشان تجمع نقط، أو استغلال الأخطاء، أو الخروج من التطبيق عشان تدوّر على الإجابة.',
          'السبام والنصب والإعلانات.',
          'إنك تنتحل شخصية حد، أو شخصية لمّة.',
          'إنك تهاجم الخدمة، أو تحاول تدخل حسابات غيرك، أو تسحب البيانات، أو تتحايل على الحدود.',
          'أي حاجة ضد القانون.',
        ],
        'وفي لمّة تلات قواعد للمحتوى، ماشية على كويزات لمّة وعلى أي كويز بتنشره إنت:',
        [
          '**الدين هو الإسلام وبس.** مفيش أسئلة عن ديانة تانية، ولا عن إله غير الله، ولا عن أعياد أو كتب أو عبادات ديانة تانية. الكنيسة أو المعبد يتذكروا كمكان وبس.',
          '**الآية بتتكتب بتشكيلها.** أي آية من القرآن الكريم بتتكتب بنص المصحف وبالتشكيل. لو كتبتها من غير تشكيل، بنشكّلها من المصحف وقت النشر. واللي مش نص المصحف ما يتكتبش على إنه قرآن.',
          '**فلسطين وبس.** الأرض اسمها فلسطين، ومفيش اسم تاني ولا عَلَم تاني ولا خريطة تانية ليها في لمّة.',
        ],
        'الكويز اللي بيخالف قاعدة منهم بيترفض وقت النشر، أو بيتراجع، أو بيتشال بعدين.',
        'في الروم، الهوست يقدر يطلّع حد من الروم أو من المكالمة ويكتم المايك بتاعه. احترم الهوست واللي معاك.',
      ],
    },
    {
      id: 'content',
      heading: 'اللي بتعمله إنت',
      body: [
        [
          'الكويزات والباكدجات والكومنتات والصور واسمك: كلها بتاعتك.',
          'لما تحط حاجة في لمّة، بتدّينا إذن، في كل العالم ومن غير مقابل ومن غير ما يكون حصري لينا، إننا نخزّنها وننسخها ونعرضها ونعدّل شكلها (زي تصغير الصورة) وننقلها جوّه لمّة ولينكاتها، عشان نشغّل الخدمة ونوصّلها للي إنت اخترت تشاركهم. الإذن ده بيخلص لما تمسح الحاجة أو تمسح حسابك، ما عدا النسخ الاحتياطية لحد ما تتمسح لوحدها، واللي القانون يطلب إننا نحتفظ بيه.',
          'الباكدج الخاصة بتاعتك بتتلعب بس في الرومات اللي إنت فيها. وأي كويز بتنشره للكل، فريقنا بيراجعه قبل ما يظهر، ومن حقنا نرفضه أو نخفيه أو نشيله بعدين.',
          'إنت مسؤول إن اللي بترفعه من حقك. ولو صاحب صورة طالب اسمه يتكتب معاها، اكتبه.',
        ],
      ],
    },
    {
      id: 'reports',
      heading: 'البلاغات والمراجعة',
      body: [
        [
          'لو شفت حاجة غلط، بلّغ عنها من التطبيق: الكويز، أو الكومنت، أو صفحة اللاعب. الطريقة مكتوبة في {support}.',
          'فريقنا بيراجع البلاغات، وممكن يخفي كويز أو يشيله، أو يمسح كومنت، أو يقفل حساب.',
          'الصور اللي بتترفع بتتفحص أوتوماتيك، وممكن تترفض.',
          'تقدر تعمل بلوك لحد من قايمة صحابك.',
          'المكالمات مش بتتسجّل. ومحدش من فريقنا يقدر يشوف أو يسمع روم إلا لو حد بلّغ عنه: ساعتها مشرف ممكن يدخله، حتى لو خاص، من غير ما يظهر لحد، ويتفرّج ويسمع على الهوا لمدة 30 دقيقة بالكتير.',
          'لو حد خالف القواعد، ممكن نبعتله تحذير بيظهرله في التطبيق، أو نحظر حسابه. الحساب المحظور بيخرج من كل الأجهزة على طول، ومش بيقدر يدخل، ولا يعمل حساب جديد بنفس الإيميل أو الرقم أو حساب Google أو Apple، لحد ما الحظر يتشال.',
          'لو حد ضايقك في مكالمة، اطلع من الروم وابعتلنا على {email}.',
        ],
      ],
    },
    {
      id: 'ours',
      heading: 'محتوى لمّة',
      body: [
        [
          'الكويزات اللي من لمّة، والأسئلة، والتصميم، والقطة نور، والأصوات، واللوجو، بتاعة لمّة أو مستخدمة بترخيص من أصحابها (والصور اللي محتاجة ذكر صاحبها بنكتبه في صفحة الكويز). تقدر تستخدمها جوّه التطبيق لنفسك، مش في حاجة تجارية.',
          'نص القرآن الكريم في لمّة هو نص مشروع «تنزيل» (النص البسيط، الإصدار 1.1) من {tanzil}، برخصة المشاع الإبداعي «نَسب المُصنَّف 3.0»، ومكتوب زي ما هو من غير أي تغيير.',
          'بنحاول الإجابات تكون صح، بس ممكن تلاقي غلطة. لو لقيت إجابة غلط، بلّغ عن الكويز واختار «إجابة غلط».',
        ],
      ],
    },
    {
      id: 'points',
      heading: 'النقط والعملات والحاجات المدفوعة',
      body: [
        [
          'النقط والعملات والبادجات والستريك لعب وبس: ملهاش قيمة فلوس، ما تتباعش وما تتحوّلش لفلوس، وممكن نغيّر طريقتها.',
          'لمّة مش بتبيع حاجة دلوقتي. لما نفتح خطط مدفوعة، هتشتريها من App Store أو Google Play، وشروطهم هي اللي ماشية على الدفع والتجديد والاسترجاع. مسح الحساب مش بيلغي الاشتراك: الغيه من المتجر.',
        ],
      ],
    },
    {
      id: 'service',
      heading: 'الخدمة نفسها',
      body: [
        [
          'لمّة ببلاش ولسه بتكبر. ممكن نضيف أو نغيّر أو نشيل مميزات، وبعض الحاجات (زي المكالمات والإجابة بالصوت والذكاء الاصطناعي) ممكن تكون مقفولة في أوقات.',
          'بنقدّم لمّة «زي ما هي» و«حسب المتاح»، من غير أي ضمان إنها هتفضل شغالة من غير أعطال أو إنها تنفع لغرض معيّن، لأقصى حد يسمح بيه القانون.',
        ],
      ],
    },
    {
      id: 'liability',
      heading: 'حدود مسؤوليتنا',
      body: [
        'لأقصى حد يسمح بيه القانون، لمّة مش مسؤولة عن أي خسارة غير مباشرة، ولا عن ضياع تقدّم أو بيانات، ولا عن اللي بيكتبه أو بيعمله لاعيبة تانيين. ولو طلعنا مسؤولين عن حاجة، مسؤوليتنا ما تزيدش عن اللي دفعته للمّة في الـ 12 شهر اللي فاتوا. الكلام ده مش بيلغي أي حق القانون بيدّيهولك ومينفعش يتلغي.',
      ],
    },
    {
      id: 'ending',
      heading: 'إيقاف الحساب',
      body: [
        [
          'تقدر تبطّل تستخدم لمّة وتمسح حسابك في أي وقت ({privacy} بتشرح إزاي).',
          'ممكن نحذّر أو نوقف أو نقفل أي حساب بيخالف الشروط دي أو بيأذي غيره، أو لو القانون طلب كده. الحساب الموقوف ما ينفعش يتعمل بدله حساب جديد بنفس الإيميل أو الرقم أو حساب Google أو Apple. لو حسابك اتقفل وشايف إن ده غلط، ابعتلنا على {email}.',
        ],
      ],
    },
    {
      id: 'stores',
      heading: 'المتاجر',
      body: [
        'لو نزّلت لمّة من App Store أو Google Play أو AppGallery، شروط المتجر ماشية عليك كمان. المتجر مش مسؤول عن لمّة ولا عن الدعم بتاعها، إحنا اللي مسؤولين.',
      ],
    },
    {
      id: 'changes',
      heading: 'لو غيّرنا الشروط',
      body: [
        'هنحدّث تاريخ «آخر تحديث»، ولو التغيير كبير هنقولّك في التطبيق قبلها. لو كمّلت تستخدم لمّة بعد التغيير، يبقى إنت موافق عليه.',
      ],
    },
    {
      id: 'contact',
      heading: 'كلّمنا',
      body: ['أي سؤال عن الشروط دي: {email}.'],
    },
  ],
};

const termsEn: LegalDoc = {
  title: 'Terms of use',
  description: 'The rules we all play by in Lamma.',
  contents: true,
  intro: [
    "Welcome to Lamma. These terms are the agreement between you and Lamma when you use the app or its links. By using Lamma you agree to them; if you don't agree, please don't use it. Please also read the {privacy}.",
  ],
  sections: [
    {
      id: 'who',
      heading: 'Who can play',
      body: [
        [
          'You must be 13 or older.',
          'If you are under the age of majority where you live, a parent or guardian must agree to these terms.',
          "If we closed an account of yours for breaking the rules, don't create a new one without our permission.",
        ],
      ],
    },
    {
      id: 'account',
      heading: 'Your account',
      body: [
        [
          'Keep your details accurate and your password secret. You are responsible for what happens on your account.',
          "One person per account. Don't sell it or give it to anyone.",
          'A guest account lives on the phone you play on: if you log out of it or lose the phone, your progress is lost. Create an account to keep it.',
          'Your name, username and picture must follow the rules below.',
        ],
      ],
    },
    {
      id: 'rules',
      heading: 'Playing by the rules',
      body: [
        'Lamma is made for people to get together and have fun. In names, pictures, comments, quizzes, packs, rooms and calls, do not:',
        [
          'Harass, threaten or bully anyone, or stir up hatred or violence.',
          'Post sexual, violent or disgusting content.',
          "Share someone's personal details (number, address, photos) without their permission.",
          "Upload anything you don't have the right to share, such as copyrighted pictures or questions.",
          'Cheat: bots or scripts, modifying the app, several accounts to farm points, exploiting bugs, or leaving the app to look up answers.',
          'Spam, scam or advertise.',
          'Pretend to be someone else, or to be Lamma.',
          "Attack the service, try to get into other people's accounts, scrape data or get around limits.",
          'Do anything illegal.',
        ],
        "Lamma also has three content rules. They hold for Lamma's own quizzes and for any quiz you publish:",
        [
          "**Religion is Islam only.** No questions about another religion, a god other than Allah, or another religion's feasts, scriptures or worship. A church or a temple may be named as a place, nothing more.",
          '**An ayah is written with its tashkil.** Any ayah of the Quran is written in the wording of the mushaf, with its vowel marks. If you write one without them, we add them from the mushaf when you publish. Wording that is not in the mushaf is never presented as Quran.',
          '**Palestine only.** The land is called Palestine, and no other name, flag or map for it appears in Lamma.',
        ],
        'A quiz that breaks one of them is refused when you publish it, sent to review, or removed later.',
        'In a room, the host can remove someone from the room or the call and mute their microphone. Respect the host and the people with you.',
      ],
    },
    {
      id: 'content',
      heading: 'What you make',
      body: [
        [
          'Your quizzes, packs, comments, pictures and name are yours.',
          'When you put something in Lamma, you give us a worldwide, royalty-free, non-exclusive permission to store, copy, show, adapt the format of (for example, resize a picture) and transmit it within Lamma and its links, to run the service and deliver it to the people you chose to share it with. This permission ends when you delete the item or your account, except for backups until they expire on their own and anything the law requires us to keep.',
          'Your private pack is played only in rooms you are in. Any quiz you publish for everyone is reviewed by our team before it appears, and we may decline, hide or remove it later.',
          "You are responsible for having the right to what you upload. If a picture's owner asks to be credited, add the credit.",
        ],
      ],
    },
    {
      id: 'reports',
      heading: 'Reports and moderation',
      body: [
        [
          "If you see something wrong, report it from the app: the quiz, the comment or the player's page. The {support} page shows how.",
          'Our team reviews reports and may hide or remove a quiz, delete a comment or close an account.',
          'Uploaded pictures are checked automatically and may be rejected.',
          'You can block someone from your friends list.',
          "Calls aren't recorded. Nobody on our team can see or hear a room unless someone reports it: then a moderator may join it, private rooms included, without being shown to anyone, and watch and listen live for up to 30 minutes.",
          "If someone breaks the rules, we may send them a warning they see in the app, or block their account. A blocked account is signed out on every device at once and can't sign in, or sign up again with the same email, phone number, Google or Apple account, until the block is lifted.",
          'If someone bothers you in a call, leave the room and write to {email}.',
        ],
      ],
    },
    {
      id: 'ours',
      heading: "Lamma's content",
      body: [
        [
          "Lamma's own quizzes, questions, design, Nour the cat, sounds and logo belong to Lamma or are used under licence from their owners (pictures that need a credit show it on the quiz page). You may use them in the app for yourself, not commercially.",
          'The text of the Quran in Lamma is the Tanzil Quran Text (Simple Plain, version 1.1) from {tanzil}, under the Creative Commons Attribution 3.0 licence, and it is kept exactly as published.',
          'We try to get every answer right, but you may find a mistake. If you do, report the quiz and pick "Wrong answer".',
        ],
      ],
    },
    {
      id: 'points',
      heading: 'Points, coins and paid features',
      body: [
        [
          'XP, coins, badges and streaks are part of the game only: they have no money value, cannot be sold or exchanged for money, and we may change how they work.',
          "Lamma sells nothing today. When we open paid plans, you will buy them through the App Store or Google Play, and the store's terms govern payment, renewal and refunds. Deleting your account doesn't cancel a subscription: cancel it in the store.",
        ],
      ],
    },
    {
      id: 'service',
      heading: 'The service',
      body: [
        [
          'Lamma is free and still growing. We may add, change or remove features, and some (such as calls, spoken answers and AI) may be switched off at times.',
          'To the fullest extent the law allows, Lamma is provided "as is" and "as available", without any warranty that it will run without interruption or errors or that it fits a particular purpose.',
        ],
      ],
    },
    {
      id: 'liability',
      heading: 'Limits on our liability',
      body: [
        "To the fullest extent the law allows, Lamma is not liable for any indirect loss, for lost progress or data, or for what other players write or do. If we are found liable for something, our liability is limited to what you paid Lamma in the 12 months before the claim. Nothing here removes rights the law gives you that can't be removed.",
      ],
    },
    {
      id: 'ending',
      heading: 'Ending your use',
      body: [
        [
          'You can stop using Lamma and delete your account at any time (the {privacy} explains how).',
          "We may warn, suspend or close an account that breaks these terms or harms others, or when the law requires it. A suspended account can't be replaced by a new one with the same email, phone number, Google or Apple account. If your account was closed and you think that was a mistake, write to {email}.",
        ],
      ],
    },
    {
      id: 'stores',
      heading: 'App stores',
      body: [
        "If you got Lamma from the App Store, Google Play or AppGallery, that store's terms also apply to you. The store is not responsible for Lamma or its support; we are.",
      ],
    },
    {
      id: 'changes',
      heading: 'Changes to these terms',
      body: [
        'We will update the "Last updated" date, and for important changes we will tell you in the app beforehand. If you keep using Lamma after a change, you accept it.',
      ],
    },
    {
      id: 'contact',
      heading: 'Contact us',
      body: ['Any question about these terms: {email}.'],
    },
  ],
};

const supportAr: LegalDoc = {
  title: 'المساعدة والدعم',
  description:
    'محتاج مساعدة في لمّة؟ هنا إزاي تكلّمنا، وتبلّغ عن حد، أو تمسح حسابك.',
  intro: [
    'محتاج مساعدة؟ إحنا هنا. ابعتلنا على {email} وهنرد عليك في أقرب وقت.',
  ],
  sections: [
    {
      id: 'contact',
      heading: 'كلّمنا',
      body: [
        [
          'ابعتلنا على {email}.',
          'عشان نساعدك أسرع، قولّنا اسمك أو اسم المستخدم في لمّة، ونوع موبايلك، وإيه اللي حصل بالظبط، ولو تقدر ابعت سكرين شوت.',
          'لو بتكلّمنا عن حسابك، ابعت من الإيميل اللي عامل بيه الحساب، أو قول لنا رقم الموبايل اللي بتدخل بيه.',
        ],
      ],
    },
    {
      id: 'faq',
      heading: 'أسئلة بتتسأل كتير',
      body: [
        [
          '**الكود ما وصلش؟** الكود ممكن ياخد دقيقة. بص في الـ Spam أو الـ Junk، ولو مش لاقيه دوس «ابعت الكود تاني».',
          '**داخل برقم موبايلك والكود ما وصلش؟** الكود بييجي في رسالة SMS أو رسالة واتساب على الرقم ده، والتطبيق بيقولك فين. استنى دقيقة قبل ما تطلب كود تاني. ولو مفيش حاجة وصلت، اتأكد من الرقم ومن إن الموبايل فيه شبكة، ولو الكود على واتساب يبقى لازم الرقم عليه واتساب. وتقدر تعمل حسابك بالإيميل أو Google أو Apple.',
          '**نسيت الباسورد؟** في شاشة الدخول دوس «نسيت الباسورد؟»، وهيوصلك كود على إيميلك تعمل بيه باسورد جديد.',
          '**الحساب اتقفل؟** بعد 5 محاولات دخول غلط، الحساب بيتقفل 15 دقيقة. استنى شوية وجرّب تاني، أو غيّر الباسورد.',
          '**بتلعب كضيف؟** عشان تحتفظ بتقدّمك، دوس «احفظ تقدّمك» في تبويب «أنا» واعمل حساب، وكل اللي كسبته هيفضل معاك. لو خرجت من حساب الضيف، تقدّمك هيضيع.',
          '**المايك أو الكاميرا مش شغالين؟** اسمح للمّة تستخدمهم من إعدادات الموبايل.',
          '**الإشعارات مش بتوصل؟** شغّلها من «الإعدادات» في التطبيق، ومن إعدادات الموبايل.',
        ],
      ],
    },
    {
      id: 'report',
      heading: 'بلّغ عن لاعب أو محتوى',
      body: [
        [
          '**كويز:** افتح صفحة الكويز، ودوس على «⋯» واختار «بلّغ»، وقولّنا إيه المشكلة.',
          '**كومنت:** دوس دوسة طويلة على الكومنت واختار «بلّغ».',
          '**لاعب:** افتح صفحته (دوس على اسمه على كويز عامله)، ودوس على علامة البلاغ فوق.',
          '**في روم:** لو إنت الهوست، تقدر تطلّع حد من الروم أو من المكالمة، أو تكتم المايك بتاعه. لو مش الهوست، اطلع من الروم وابعتلنا كود الروم واسم اللاعب واللي حصل على {email}.',
          '**بلوك:** من «الأصحاب» في تبويب «أنا»، دوس على «⋯» جنب صاحبك واختار «بلوك».',
        ],
        'فريقنا بيراجع كل بلاغ. ولو حد في خطر، كلّم الطوارئ في بلدك الأول.',
      ],
    },
    {
      id: 'delete',
      heading: 'امسح حسابك',
      body: [
        [
          'افتح تبويب «أنا»، ودوس على «الإعدادات»، وبعدين «امسح الحساب»، واكتب {phrase} وأكّد. الحساب بيتمسح على طول.',
          'لو عندك اشتراك من المتجر، الغيه من المتجر الأول.',
          'لو بتلعب كضيف: اعمل حساب الأول من «احفظ تقدّمك»، وبعدين امسحه.',
          'مش قادر تدخل؟ ابعتلنا على {email} من إيميل الحساب، أو قول لنا رقم الموبايل اللي بتدخل بيه.',
        ],
        'إيه اللي بيتمسح وإيه اللي بيفضل مكتوب في {privacy}.',
      ],
    },
  ],
};

const supportEn: LegalDoc = {
  title: 'Help and support',
  description:
    'Need help with Lamma? How to reach us, report someone, or delete your account.',
  intro: [
    'Need a hand? We are here. Write to {email} and we will get back to you as soon as we can.',
  ],
  sections: [
    {
      id: 'contact',
      heading: 'Contact us',
      body: [
        [
          'Write to {email}.',
          'To help us help you faster, tell us your Lamma name or username, your phone model and exactly what happened, with a screenshot if you can.',
          'If it is about your account, write from the email address on the account, or tell us the phone number you sign in with.',
        ],
      ],
    },
    {
      id: 'faq',
      heading: 'Common questions',
      body: [
        [
          '**The code didn\'t arrive?** Codes can take a minute. Check Spam or Junk, and if it isn\'t there, tap "Resend code".',
          "**Signing in with your phone number and the code didn't arrive?** It comes as a text message (SMS) or a WhatsApp message to that number, and the app says which. Wait a minute before asking for another one. If nothing arrives, check the number and that the phone has signal, and for a code on WhatsApp that the number has WhatsApp. You can also create your account with email, Google or Apple instead.",
          '**Forgot your password?** On the sign-in screen, tap "Forgot your password?" and we will email you a code to set a new one.',
          '**Account locked?** After 5 wrong sign-in attempts the account is locked for 15 minutes. Wait a little and try again, or reset your password.',
          '**Playing as a guest?** To keep your progress, tap "Save your progress" on the Me tab and create an account; everything you\'ve earned carries over. If you log out of a guest account, its progress is lost.',
          '**Microphone or camera not working?** Allow Lamma to use them in your phone settings.',
          "**Not getting notifications?** Turn them on in the app's Settings and in your phone settings.",
        ],
      ],
    },
    {
      id: 'report',
      heading: 'Report a player or content',
      body: [
        [
          '**A quiz:** open the quiz page, tap "⋯", choose Report and tell us what is wrong.',
          '**A comment:** long-press the comment and choose Report.',
          '**A player:** open their page (tap their name on a quiz they made) and tap the report flag at the top.',
          "**In a room:** if you're the host, you can remove someone from the room or the call, or mute their microphone. If you're not the host, leave the room and send us the room code, the player's name and what happened at {email}.",
          '**Block:** in Friends on the Me tab, tap "⋯" next to the friend and choose Block.',
        ],
        'Our team reviews every report. If someone is in danger, contact your local emergency services first.',
      ],
    },
    {
      id: 'delete',
      heading: 'Delete your account',
      body: [
        [
          'Open the Me tab, tap Settings, then Delete account, type {phrase} and confirm. The account is deleted right away.',
          'If you have a subscription through a store, cancel it in the store first.',
          'Playing as a guest? Create an account first from "Save your progress", then delete it.',
          "Can't sign in? Write to {email} from the account's email address, or tell us the phone number you sign in with.",
        ],
        'What is deleted and what stays is explained in the {privacy}.',
      ],
    },
  ],
};

export const LEGAL: Record<LegalPageKind, Record<LegalLang, LegalDoc>> = {
  privacy: { ar: privacyAr, en: privacyEn },
  terms: { ar: termsAr, en: termsEn },
  support: { ar: supportAr, en: supportEn },
};
