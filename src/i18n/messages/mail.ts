import { defineMessages } from '../translator';

/** Transactional email copy. `{name}` is the recipient, `{url}` the app link. */
export const mail = defineMessages({
  'common.greeting': {
    'ar-EG': 'أهلًا {name}! 👋',
    ar: 'مرحبًا {name}! 👋',
    en: 'Hey {name}! 👋',
  },
  'common.greeting_plain': {
    'ar-EG': 'أهلًا {name}!',
    ar: 'مرحبًا {name}!',
    en: 'Hey {name}!',
  },
  'common.made_by': {
    'ar-EG': 'صُنع بـ 🧠 من فريق لمّة',
    ar: 'صُنع بـ 🧠 من فريق لمّة',
    en: 'Made with 🧠 by the Lamma team',
  },
  'common.rights': {
    'ar-EG': '© {year} لمّة. جميع الحقوق محفوظة.',
    ar: '© {year} لمّة. جميع الحقوق محفوظة.',
    en: '© {year} Lamma. All rights reserved.',
  },
  'common.open_app': {
    'ar-EG': 'افتح التطبيق',
    ar: 'افتح التطبيق',
    en: 'Open the app',
  },
  'common.copy_hint': {
    'ar-EG': 'دوس على الكود مطوّل عشان تنسخه',
    ar: 'اضغط مطوّلًا على الرمز لنسخه',
    en: 'Press and hold the code to copy it',
  },
  'common.reset_password': {
    'ar-EG': '🔒 إعادة تعيين كلمة المرور',
    ar: '🔒 إعادة تعيين كلمة المرور',
    en: '🔒 Reset Password',
  },
  'common.create_account': {
    'ar-EG': '🔄 اعمل حساب جديد',
    ar: '🔄 أنشئ حسابًا جديدًا',
    en: '🔄 Create New Account',
  },
  'common.unsubscribe': {
    'ar-EG': 'مش عايز الإيميلات دي؟',
    ar: 'لا تريد هذه الرسائل؟',
    en: "Don't want these emails?",
  },
  'common.unsubscribe_link': {
    'ar-EG': 'إلغاء الاشتراك',
    ar: 'إلغاء الاشتراك',
    en: 'Unsubscribe',
  },

  'otp.title': {
    'ar-EG': 'فعّل إيميلك',
    ar: 'تأكيد بريدك الإلكتروني',
    en: 'Verify Your Email',
  },
  // The code leads the subject so it shows in the notification, and mail apps that spot
  // one-time codes (Gmail's copy chip, iOS AutoFill from Mail) find it there.
  'otp.subject': {
    'ar-EG': '🔐 {otp} هو كود التفعيل بتاعك في لمّة',
    ar: '🔐 {otp} هو رمز التحقق الخاص بك في لمّة',
    en: '🔐 {otp} is your Lamma verification code',
  },
  'otp.preheader': {
    'ar-EG': 'أهلًا {name}! استخدم الكود ده لتفعيل إيميلك.',
    ar: 'مرحبًا {name}! استخدم هذا الرمز لتأكيد بريدك.',
    en: 'Hey {name}! Use this code to verify your email.',
  },
  'otp.intro': {
    'ar-EG': 'اكتب الكود ده عشان تفعّل إيميلك وتكمّل التسجيل.',
    ar: 'أدخل هذا الرمز لتأكيد بريدك وإكمال التسجيل.',
    en: 'Enter this code to verify your email and complete your registration.',
  },
  'otp.code_label': {
    'ar-EG': 'كود التفعيل',
    ar: 'رمز التحقق',
    en: 'Your Verification Code',
  },
  'otp.expires': {
    'ar-EG':
      'الكود ده صالح لمدة {minutes} دقايق. لو مش انت اللي سجّل، تجاهل الإيميل ده.',
    ar: 'ينتهي هذا الرمز خلال {minutes} دقائق. إن لم تكن قد سجّلت، تجاهل هذه الرسالة.',
    en: "This code expires in {minutes} minutes. Didn't sign up? Just ignore this email.",
  },
  'otp.text': {
    'ar-EG':
      'أهلًا {name}! كود التفعيل بتاعك في لمّة هو: {otp}. صالح لمدة {minutes} دقايق.',
    ar: 'مرحبًا {name}! رمز التحقق الخاص بك في لمّة هو: {otp}. ينتهي خلال {minutes} دقائق.',
    en: 'Hey {name}! Your Lamma verification code is: {otp}. It expires in {minutes} minutes.',
  },

  'welcome.title': {
    'ar-EG': 'أهلًا بيك معانا',
    ar: 'أهلًا بك معنا',
    en: 'Welcome aboard',
  },
  'welcome.subject': {
    'ar-EG': '🎉 أهلًا بيك في لمّة',
    ar: '🎉 مرحبًا بك في لمّة',
    en: '🎉 Welcome to Lamma',
  },
  'welcome.preheader': {
    'ar-EG': 'أهلًا {name}! حسابك جاهز.',
    ar: 'مرحبًا {name}! حسابك جاهز.',
    en: 'Hey {name}! Your account is ready.',
  },
  'welcome.intro': {
    'ar-EG':
      'حسابك اتفعّل. افتح روم، اعزم صحابك، والعبوا أي كويز مع بعض بالصوت والفيديو. من غير إعلانات، أبدًا.',
    ar: 'تم تفعيل حسابك. افتح غرفة، وادعُ أصدقاءك، والعبوا أي كويز معًا بالصوت والفيديو. بدون إعلانات، أبدًا.',
    en: 'Your account is verified. Open a room, invite your friends, and play any quiz together with voice and video. No ads, ever.',
  },
  'welcome.text': {
    'ar-EG':
      'أهلًا بيك في لمّة يا {name}! افتح روم واعزم صحابك والعبوا مع بعض: {url}',
    ar: 'مرحبًا بك في لمّة يا {name}! افتح غرفة وادعُ أصدقاءك والعبوا معًا: {url}',
    en: 'Welcome to Lamma, {name}! Open a room, invite your friends and play together: {url}',
  },

  'reset.title': {
    'ar-EG': 'إعادة تعيين كلمة المرور',
    ar: 'إعادة تعيين كلمة المرور',
    en: 'Reset Your Password',
  },
  'reset.subject': {
    'ar-EG': '🔑 {code} هو كود إعادة تعيين كلمة المرور في لمّة',
    ar: '🔑 {code} هو رمز إعادة تعيين كلمة المرور في لمّة',
    en: '🔑 {code} is your Lamma password reset code',
  },
  'reset.preheader': {
    'ar-EG': 'أهلًا {name}! استخدم الكود ده لإعادة تعيين كلمة المرور.',
    ar: 'مرحبًا {name}! استخدم هذا الرمز لإعادة تعيين كلمة المرور.',
    en: 'Hey {name}! Use this code to reset your password.',
  },
  'reset.intro': {
    'ar-EG': 'اكتب الكود ده في التطبيق عشان تختار كلمة مرور جديدة.',
    ar: 'أدخل هذا الرمز في التطبيق لاختيار كلمة مرور جديدة.',
    en: 'Enter this code in the app to choose a new password.',
  },
  'reset.code_label': {
    'ar-EG': 'كود إعادة التعيين',
    ar: 'رمز إعادة التعيين',
    en: 'Reset Code',
  },
  'reset.expires': {
    'ar-EG':
      'الكود ده صالح لمدة {minutes} دقايق. لو مش انت اللي طلبه، تجاهل الإيميل ده.',
    ar: 'ينتهي هذا الرمز خلال {minutes} دقائق. إن لم تطلبه، تجاهل هذه الرسالة.',
    en: 'This code expires in {minutes} minutes. If you did not ask for it, ignore this email.',
  },
  'reset.text': {
    'ar-EG':
      'أهلًا {name}! كود إعادة تعيين كلمة المرور هو: {code}. صالح لمدة {minutes} دقايق.',
    ar: 'مرحبًا {name}! رمز إعادة تعيين كلمة المرور هو: {code}. ينتهي خلال {minutes} دقائق.',
    en: 'Hey {name}! Your password reset code is: {code}. It expires in {minutes} minutes.',
  },

  'changed.title': {
    'ar-EG': 'كلمة المرور اتغيرت',
    ar: 'تم تغيير كلمة المرور',
    en: 'Password Changed',
  },
  'changed.subject': {
    'ar-EG': '🔒 كلمة المرور بتاعتك اتغيرت',
    ar: '🔒 تم تغيير كلمة المرور الخاصة بك',
    en: '🔒 Your password was changed',
  },
  'changed.preheader': {
    'ar-EG': '{name}، كلمة المرور بتاعتك في لمّة اتغيرت دلوقتي.',
    ar: '{name}، تم تغيير كلمة المرور الخاصة بك في لمّة للتو.',
    en: '{name}, your Lamma password was just changed.',
  },
  'changed.heading': {
    'ar-EG': 'كلمة المرور اتحدثت ✅',
    ar: 'تم تحديث كلمة المرور ✅',
    en: 'Password Updated ✅',
  },
  'changed.intro': {
    'ar-EG':
      'أهلًا {name}، كلمة المرور اتغيرت بنجاح. لو مش انت اللي غيرتها، غيّرها تاني فورًا.',
    ar: 'مرحبًا {name}، تم تغيير كلمة المرور بنجاح. إن لم تقم بهذا التغيير، أعد تعيينها فورًا.',
    en: 'Hi {name}, your password was successfully changed. If you did not make this change, please reset your password immediately.',
  },
  'changed.not_you': {
    'ar-EG': '⚠️ مش انت اللي عملت كده؟',
    ar: '⚠️ لم تقم بهذا؟',
    en: "⚠️ Didn't do this?",
  },
  'changed.not_you_hint': {
    'ar-EG': 'غيّر كلمة المرور فورًا عشان تأمّن حسابك.',
    ar: 'أعد تعيين كلمة المرور فورًا لتأمين حسابك.',
    en: 'Reset your password immediately to secure your account.',
  },
  'changed.text': {
    'ar-EG':
      'أهلًا {name}، كلمة المرور بتاعتك في لمّة اتغيرت. لو مش انت، غيّرها من هنا: {url}',
    ar: 'مرحبًا {name}، تم تغيير كلمة المرور الخاصة بك في لمّة. إن لم تكن أنت، أعد تعيينها من هنا: {url}',
    en: "Hi {name}, your Lamma password was changed. If this wasn't you, reset it here: {url}",
  },

  'locked.title': {
    'ar-EG': 'الحساب اتقفل',
    ar: 'تم قفل الحساب',
    en: 'Account Locked',
  },
  'locked.subject': {
    'ar-EG': '🚨 حسابك اتقفل مؤقتًا',
    ar: '🚨 تم قفل حسابك مؤقتًا',
    en: '🚨 Your account has been temporarily locked',
  },
  'locked.preheader': {
    'ar-EG': '{name}، حسابك في لمّة اتقفل بسبب محاولات دخول فاشلة كتير.',
    ar: '{name}، تم قفل حسابك في لمّة بسبب محاولات دخول فاشلة متكررة.',
    en: '{name}, your Lamma account was locked due to multiple failed login attempts.',
  },
  'locked.heading': {
    'ar-EG': 'الحساب متقفل مؤقتًا',
    ar: 'الحساب مقفل مؤقتًا',
    en: 'Account Temporarily Locked',
  },
  'locked.intro': {
    'ar-EG':
      'أهلًا {name}، لقينا {attempts} محاولات دخول فاشلة على حسابك. عشان أمانك، الحساب اتقفل لمدة {minutes} دقيقة.',
    ar: 'مرحبًا {name}، رصدنا {attempts} محاولات دخول فاشلة على حسابك. حفاظًا على أمانك، تم قفل الحساب لمدة {minutes} دقيقة.',
    en: 'Hi {name}, we detected {attempts} failed login attempts on your account. For your security, your account has been locked for {minutes} minutes.',
  },
  'locked.not_you': {
    'ar-EG': '⚠️ مش انت؟',
    ar: '⚠️ لست أنت؟',
    en: '⚠️ Not you?',
  },
  'locked.not_you_hint': {
    'ar-EG': 'ممكن حد يكون بيحاول يدخل حسابك. ننصحك تغيّر كلمة المرور.',
    ar: 'قد يحاول أحدهم الدخول إلى حسابك. ننصحك بإعادة تعيين كلمة المرور.',
    en: 'Someone may be trying to access your account. We recommend resetting your password.',
  },
  'locked.text': {
    'ar-EG':
      'أهلًا {name}، حسابك اتقفل بعد {attempts} محاولات دخول فاشلة. هيتفتح بعد {minutes} دقيقة. إعادة تعيين كلمة المرور: {url}',
    ar: 'مرحبًا {name}، تم قفل حسابك بعد {attempts} محاولات دخول فاشلة. سيُفتح بعد {minutes} دقيقة. إعادة تعيين كلمة المرور: {url}',
    en: 'Hi {name}, your account was locked after {attempts} failed login attempts. It will unlock in {minutes} minutes. Reset password: {url}',
  },

  'deleted.title': {
    'ar-EG': 'الحساب اتحذف',
    ar: 'تم حذف الحساب',
    en: 'Account Deleted',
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
  'deleted.intro': {
    'ar-EG':
      'أهلًا {name}، حسابك وكل بياناتك اتحذفوا نهائيًا. زعلانين إنك مشيت 💜',
    ar: 'مرحبًا {name}، تم حذف حسابك وجميع بياناتك نهائيًا. يحزننا رحيلك 💜',
    en: "Hi {name}, your account and all data have been permanently removed. We're sad to see you go 💜",
  },
  'deleted.text': {
    'ar-EG':
      'أهلًا {name}، حسابك في لمّة اتحذف نهائيًا. تقدر تعمل حساب جديد: {url}',
    ar: 'مرحبًا {name}، تم حذف حسابك في لمّة نهائيًا. يمكنك إنشاء حساب جديد: {url}',
    en: 'Hi {name}, your Lamma account has been permanently deleted. Create a new one: {url}',
  },
});
