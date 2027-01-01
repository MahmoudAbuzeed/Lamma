import { defineMessages } from '../translator';

/** The link host's pages for a shared invite opened in a browser. */
export const link = defineMessages({
  brand: { 'ar-EG': 'لمّة', ar: 'لمّة', en: 'Lamma' },
  tagline: {
    'ar-EG': 'أسئلة وتحديات تلعبها مع صحابك، من غير إعلانات.',
    ar: 'أسئلة وتحدّيات تلعبها مع أصدقائك، بلا إعلانات.',
    en: 'Trivia and challenges to play with friends, ad-free.',
  },
  'room.invited': {
    'ar-EG': 'اتعزمت على لمّة',
    ar: 'أنت مدعوّ إلى لمّة',
    en: 'You are invited to a Lamma room',
  },
  'room.invited_by': {
    'ar-EG': '{name} عزمك على لمّة',
    ar: '{name} يدعوك إلى لمّة',
    en: '{name} invited you to a Lamma room',
  },
  'room.titled': {
    'ar-EG': 'الروم: {title}',
    ar: 'الغرفة: {title}',
    en: 'Room: {title}',
  },
  'room.hosted_by': {
    'ar-EG': 'روم {name}',
    ar: 'غرفة {name}',
    en: "{name}'s room",
  },
  'room.quiz': {
    'ar-EG': 'الكويز: {title}',
    ar: 'المسابقة: {title}',
    en: 'Quiz: {title}',
  },
  'room.code': { 'ar-EG': 'كود الروم', ar: 'رمز الغرفة', en: 'Room code' },
  'room.after_install': {
    'ar-EG': 'بعد ما تنزّل لمّة افتح اللينك ده تاني، أو اكتب الكود جوّه لمّة.',
    ar: 'بعد تثبيت لمّة افتح هذا الرابط مجددًا، أو اكتب الرمز داخل لمّة.',
    en: 'After installing Lamma, open this link again or type the code in the app.',
  },
  'friend.invited': {
    'ar-EG': 'صاحبك عايز يضيفك على لمّة',
    ar: 'صديقك يريد إضافتك على لمّة',
    en: 'A friend wants to add you on Lamma',
  },
  'friend.invited_by': {
    'ar-EG': '{name} عايز يضيفك على لمّة',
    ar: '{name} يريد إضافتك صديقًا على لمّة',
    en: '{name} wants to add you on Lamma',
  },
  'friend.after_install': {
    'ar-EG': 'بعد ما تنزّل لمّة افتح اللينك ده تاني.',
    ar: 'بعد تثبيت لمّة افتح هذا الرابط مجددًا.',
    en: 'After installing Lamma, open this link again.',
  },
  'dare.title': {
    'ar-EG': '{name} بيتحداك في «{game}»',
    ar: '{name} يتحداك في «{game}»',
    en: '{name} dares you at “{game}”',
  },
  'dare.score': {
    'ar-EG': 'النتيجة: {score}. تقدر تجيب أكتر؟ هتلعب نفس الجولة بالظبط.',
    ar: 'النتيجة: {score}. هل تستطيع أن تحرز أكثر؟ ستلعب الجولة نفسها تمامًا.',
    en: 'The score to beat is {score}. You play exactly the same round.',
  },
  'dare.any': {
    'ar-EG': 'صاحبك بيتحداك على لمّة',
    ar: 'صديقك يتحداك على لمّة',
    en: 'A friend dares you on Lamma',
  },
  'dare.after_install': {
    'ar-EG': 'بعد ما تنزّل لمّة افتح اللينك ده تاني.',
    ar: 'بعد تثبيت لمّة افتح هذا الرابط مجددًا.',
    en: 'After installing Lamma, open this link again.',
  },
  open: { 'ar-EG': 'افتح في لمّة', ar: 'افتح في لمّة', en: 'Open in Lamma' },
  copy: { 'ar-EG': 'انسخ', ar: 'انسخ', en: 'Copy' },
  copied: { 'ar-EG': 'اتنسخ', ar: 'تم النسخ', en: 'Copied' },
  desktop: {
    'ar-EG': 'فاتح من الكمبيوتر؟ افتح اللينك ده من موبايلك.',
    ar: 'تتصفّح من حاسوب؟ افتح هذا الرابط من هاتفك.',
    en: 'On a computer? Open this link on your phone.',
  },
  get: {
    'ar-EG': 'لسه ما نزّلتش لمّة؟',
    ar: 'لم تثبّت لمّة بعد؟',
    en: 'No Lamma yet?',
  },
  'store.app_store': {
    'ar-EG': 'نزّلها من App Store',
    ar: 'حمّلها من App Store',
    en: 'Download on the App Store',
  },
  'store.testflight': {
    'ar-EG': 'جرّبها على TestFlight',
    ar: 'جرّبها عبر TestFlight',
    en: 'Try it on TestFlight',
  },
  'store.play': {
    'ar-EG': 'نزّلها من Google Play',
    ar: 'حمّلها من Google Play',
    en: 'Get it on Google Play',
  },
  'billing.paid.title': {
    'ar-EG': 'الدفع تمّ',
    ar: 'تمّ الدفع',
    en: 'Payment received',
  },
  'billing.paid.body': {
    'ar-EG': 'ارجع للمّة. اللي اشتريته بيتفعّل في لحظات.',
    ar: 'عد إلى لمّة. يُفعَّل ما اشتريته خلال لحظات.',
    en: 'Go back to Lamma. What you bought is active within a moment.',
  },
  'billing.pending.title': {
    'ar-EG': 'الدفع لسه بيتأكّد',
    ar: 'الدفع قيد التأكيد',
    en: 'Your payment is being confirmed',
  },
  'billing.pending.body': {
    'ar-EG': 'أول ما يتأكّد هتلاقي اللي اشتريته في لمّة.',
    ar: 'فور تأكيده تجد ما اشتريته في لمّة.',
    en: 'Once it is confirmed, what you bought shows up in Lamma.',
  },
  'billing.failed.title': {
    'ar-EG': 'الدفع ما تمّش',
    ar: 'لم يتمّ الدفع',
    en: 'The payment did not go through',
  },
  'billing.failed.body': {
    'ar-EG': 'ارجع للمّة وجرّب تاني.',
    ar: 'عد إلى لمّة وحاول مجددًا.',
    en: 'Go back to Lamma and try again.',
  },
  'billing.unknown.title': {
    'ar-EG': 'ارجع للمّة',
    ar: 'عد إلى لمّة',
    en: 'Back to Lamma',
  },
  'billing.unknown.body': {
    'ar-EG': 'لو الدفع تمّ، هتلاقي اللي اشتريته في التطبيق.',
    ar: 'إن تمّ الدفع فستجد ما اشتريته في التطبيق.',
    en: 'If the payment went through, what you bought is in the app.',
  },
  'ended.title': {
    'ar-EG': 'الدعوة دي خلصت',
    ar: 'انتهت هذه الدعوة',
    en: 'This invite has ended',
  },
  'ended.room': {
    'ar-EG': 'الروم اتقفل أو اللينك انتهى. اطلب من صاحبك لينك جديد.',
    ar: 'أُغلقت الغرفة أو انتهت صلاحية الرابط. اطلب من صديقك رابطًا جديدًا.',
    en: 'The room has closed or the link has expired. Ask your friend for a new one.',
  },
  'ended.dare': {
    'ar-EG': 'التحدّي ده خلص وقته. اطلب من صاحبك واحد جديد.',
    ar: 'انتهى وقت هذا التحدي. اطلب من صديقك تحديًا جديدًا.',
    en: 'This dare has run out. Ask your friend for a new one.',
  },
  'ended.friend': {
    'ar-EG': 'اللينك ده انتهى. اطلب من صاحبك لينك جديد.',
    ar: 'انتهت صلاحية هذا الرابط. اطلب من صديقك رابطًا جديدًا.',
    en: 'This link has expired. Ask your friend for a new one.',
  },
  'bad.title': {
    'ar-EG': 'اللينك ده مش مظبوط',
    ar: 'هذا الرابط غير صالح',
    en: 'This link is not valid',
  },
  'bad.body': {
    'ar-EG': 'اتأكد إنك نسخت اللينك كله، أو اطلب من صاحبك يبعته تاني.',
    ar: 'تأكّد من نسخ الرابط كاملًا، أو اطلب من صديقك إرساله مجددًا.',
    en: 'Check that you copied the whole link, or ask your friend to send it again.',
  },
});
