import { defineMessages } from '../../translator';

/** Sign-in, sessions, profile and sign-up validation. */
export const authErrors = defineMessages({
  REFRESH_AS_ACCESS: {
    'ar-EG': 'التوكن ده مش صالح للطلب ده.',
    ar: 'هذا الرمز غير صالح لهذا الطلب.',
    en: 'A refresh token cannot be used as an access token.',
  },
  EMAIL_NOT_VERIFIED: {
    'ar-EG': 'فعّل إيميلك الأول.',
    ar: 'يجب تفعيل بريدك الإلكتروني أولًا.',
    en: 'Verify your email first.',
  },
  ACCOUNT_SUSPENDED: {
    'ar-EG': 'حسابك موقوف.',
    ar: 'تم إيقاف حسابك.',
    en: 'Your account has been suspended.',
  },
  ACCOUNT_SUSPENDED_REASON: {
    'ar-EG': 'حسابك موقوف: {reason}',
    ar: 'تم إيقاف حسابك: {reason}',
    en: 'Your account has been suspended: {reason}',
  },
  GUEST_RESTRICTED: {
    'ar-EG': 'سجّل بحساب عشان تعمل كده.',
    ar: 'سجّل بحساب للقيام بهذا الإجراء.',
    en: 'Sign in with an account to do this.',
  },
  NOT_A_GUEST: {
    'ar-EG': 'إنت مسجّل بحساب بالفعل.',
    ar: 'أنت مسجّل بحساب بالفعل.',
    en: 'You already have an account.',
  },
  PASSWORD_TOO_SHORT: {
    'ar-EG': 'الباسورد لازم يكون 8 حروف على الأقل.',
    ar: 'يجب أن تتكون كلمة المرور من 8 أحرف على الأقل.',
    en: 'Password must be at least 8 characters.',
  },
  PASSWORD_NEEDS_LETTER: {
    'ar-EG': 'الباسورد لازم يكون فيه حرف.',
    ar: 'يجب أن تحتوي كلمة المرور على حرف.',
    en: 'Password must contain a letter.',
  },
  PASSWORD_NEEDS_DIGIT: {
    'ar-EG': 'الباسورد لازم يكون فيه رقم.',
    ar: 'يجب أن تحتوي كلمة المرور على رقم.',
    en: 'Password must contain a number.',
  },
  AGE_CONFIRMATION_REQUIRED: {
    'ar-EG': 'لازم تأكد إن عندك 13 سنة أو أكتر.',
    ar: 'يجب تأكيد أن عمرك 13 عامًا أو أكثر.',
    en: 'You must confirm you are 13 or older.',
  },
  LOCALE_UNSUPPORTED: {
    'ar-EG': 'اللغة دي مش مدعومة.',
    ar: 'هذه اللغة غير مدعومة.',
    en: 'This language is not supported.',
  },
  SIGNUP_VELOCITY: {
    'ar-EG': 'اتعملت حسابات كتير من الشبكة دي مؤخرًا. جرب تاني بعدين.',
    ar: 'أُنشئت حسابات كثيرة من هذه الشبكة مؤخرًا. حاول مرة أخرى لاحقًا.',
    en: 'Too many accounts have been created from this network recently. Please try again later.',
  },
  DISPOSABLE_EMAIL: {
    'ar-EG': 'سجّل بإيميل دايم من فضلك.',
    ar: 'يرجى التسجيل بعنوان بريد إلكتروني دائم.',
    en: 'Please sign up with a permanent email address.',
  },
  POW_FAILED: {
    'ar-EG': 'التحقق فشل. أعد المحاولة من فضلك.',
    ar: 'فشل التحقق. يرجى إعادة المحاولة.',
    en: 'Verification failed. Please retry the challenge.',
  },
  CAPTCHA_FAILED: {
    'ar-EG': 'التحقق من إنك مش روبوت فشل.',
    ar: 'فشل التحقق من أنك لست روبوتًا.',
    en: 'CAPTCHA verification failed.',
  },
  EMAIL_ALREADY_REGISTERED: {
    'ar-EG': 'الإيميل ده متسجل قبل كده.',
    ar: 'هذا البريد الإلكتروني مسجّل بالفعل.',
    en: 'Email already registered.',
  },
  OTP_INVALID: {
    'ar-EG': 'الكود غلط أو انتهت صلاحيته.',
    ar: 'الرمز غير صحيح أو انتهت صلاحيته.',
    en: 'Invalid or expired code.',
  },
  OTP_LOCKED: {
    'ar-EG': 'أكواد غلط كتير. جرب تاني بعد {mins} دقيقة.',
    ar: 'رموز خاطئة كثيرة. حاول مرة أخرى بعد {mins} دقيقة.',
    en: 'Too many incorrect codes. Try again in {mins} minute(s).',
  },
  INVALID_CREDENTIALS: {
    'ar-EG': 'الإيميل أو الباسورد غلط.',
    ar: 'البريد الإلكتروني أو كلمة المرور غير صحيحة.',
    en: 'Invalid email or password.',
  },
  ACCOUNT_LOCKED: {
    'ar-EG': 'الحساب اتقفل مؤقتًا. جرب تاني بعد {mins} دقيقة.',
    ar: 'الحساب مقفل مؤقتًا. حاول مرة أخرى بعد {mins} دقيقة.',
    en: 'Account locked. Try again after {mins} minute(s).',
  },
  REFRESH_INVALID: {
    'ar-EG': 'الجلسة انتهت. سجّل دخول تاني.',
    ar: 'انتهت الجلسة. يرجى تسجيل الدخول مجددًا.',
    en: 'Invalid or expired refresh token.',
  },
  REFRESH_NOT_REFRESH: {
    'ar-EG': 'التوكن ده مش توكن تجديد.',
    ar: 'هذا الرمز ليس رمز تجديد.',
    en: 'Not a refresh token.',
  },
  REFRESH_REVOKED: {
    'ar-EG': 'التوكن ده اتلغى. سجّل دخول تاني.',
    ar: 'تم إلغاء هذا الرمز. يرجى تسجيل الدخول مجددًا.',
    en: 'Refresh token was revoked.',
  },
  SESSION_SIGNED_OUT: {
    'ar-EG': 'الجلسة دي اتسجل خروجها. سجّل دخول تاني.',
    ar: 'تم تسجيل الخروج من هذه الجلسة. يرجى تسجيل الدخول مجددًا.',
    en: 'Session was signed out.',
  },
  GUEST_PLAY_OFF: {
    'ar-EG': 'اللعب كضيف مش متاح دلوقتي.',
    ar: 'اللعب كضيف غير متاح حاليًا.',
    en: 'Guest play is disabled.',
  },
  SOCIAL_NO_EMAIL: {
    'ar-EG': 'الحساب ده مفيهوش إيميل.',
    ar: 'لا يحتوي هذا الحساب على بريد إلكتروني.',
    en: 'Account has no email.',
  },
  USERNAME_TAKEN: {
    'ar-EG': 'اسم المستخدم ده محجوز.',
    ar: 'اسم المستخدم هذا محجوز.',
    en: 'Username is taken.',
  },
  SUPER_ADMIN_REQUIRED: {
    'ar-EG': 'الأداة دي لفريق الإشراف بس.',
    ar: 'هذه الأداة لفريق الإشراف فقط.',
    en: 'Moderator access required.',
  },
  STAFF_TOKEN_REQUIRED: {
    'ar-EG': 'التغيير ده بيتعمل من صفحات الأدمن بس.',
    ar: 'يتم هذا التغيير من صفحات الإدارة فقط.',
    en: 'This change is made from the admin pages only.',
  },
  MODERATION_PROTECTED: {
    'ar-EG': 'مينفعش تحذّر أو تحظر الحساب ده.',
    ar: 'لا يمكن تحذير هذا الحساب أو حظره.',
    en: 'This account cannot be warned or blocked.',
  },
  WARNING_NOT_FOUND: {
    'ar-EG': 'التحذير ده مش موجود.',
    ar: 'هذا التحذير غير موجود.',
    en: 'Warning not found.',
  },
  ACCOUNT_PROTECTED: {
    'ar-EG': 'الحساب ده محمي ومينفعش يتمسح من هنا.',
    ar: 'هذا الحساب محمي ولا يمكن حذفه من هنا.',
    en: 'This account is protected and cannot be deleted here.',
  },
  USER_NOT_FOUND: {
    'ar-EG': 'المستخدم ده مش موجود.',
    ar: 'المستخدم غير موجود.',
    en: 'User not found.',
  },
  GOOGLE_NOT_CONFIGURED: {
    'ar-EG': 'تسجيل الدخول بجوجل مش متاح دلوقتي.',
    ar: 'تسجيل الدخول عبر جوجل غير متاح حاليًا.',
    en: 'Google sign-in is not configured.',
  },
  GOOGLE_TOKEN_INVALID: {
    'ar-EG': 'توكن جوجل مش صحيح.',
    ar: 'رمز جوجل غير صالح.',
    en: 'Invalid Google token.',
  },
  GOOGLE_EMAIL_UNVERIFIED: {
    'ar-EG': 'إيميل حساب جوجل مش مفعّل.',
    ar: 'بريد حساب جوجل غير مُفعّل.',
    en: 'Google account email is not verified.',
  },
  APPLE_NOT_CONFIGURED: {
    'ar-EG': 'تسجيل الدخول بآبل مش متاح دلوقتي.',
    ar: 'تسجيل الدخول عبر آبل غير متاح حاليًا.',
    en: 'Apple sign-in is not configured.',
  },
  APPLE_TOKEN_INVALID: {
    'ar-EG': 'توكن آبل مش صحيح.',
    ar: 'رمز آبل غير صالح.',
    en: 'Invalid Apple token.',
  },
  APPLE_EMAIL_UNVERIFIED: {
    'ar-EG': 'إيميل حساب آبل مش مفعّل.',
    ar: 'بريد حساب آبل غير مُفعّل.',
    en: 'Apple account email is not verified.',
  },
  APPLE_CHALLENGE_INVALID: {
    'ar-EG': 'محاولة الدخول بآبل دي انتهت. جرّب تاني.',
    ar: 'انتهت صلاحية محاولة الدخول عبر آبل. حاول مرة أخرى.',
    en: 'This Apple sign-in attempt has expired. Try again.',
  },
  APPLE_CHALLENGE_REQUIRED: {
    'ar-EG': 'حدّث التطبيق عشان تدخل بآبل.',
    ar: 'حدّث التطبيق لتسجيل الدخول عبر آبل.',
    en: 'Update the app to sign in with Apple.',
  },
  APPLE_CODE_INVALID: {
    'ar-EG': 'آبل مأكدتش إن ده حسابك. جرّب تاني.',
    ar: 'لم تؤكد آبل أن هذا حسابك. حاول مرة أخرى.',
    en: 'Apple did not confirm this is your account. Try again.',
  },
  APPLE_CONFIRM_REQUIRED: {
    'ar-EG': 'أكّد بحساب آبل الأول عشان نحذف الحساب.',
    ar: 'أكّد عبر حساب آبل أولًا لحذف الحساب.',
    en: 'Confirm with Apple first to delete this account.',
  },
  APPLE_UNAVAILABLE: {
    'ar-EG': 'آبل مش بترد دلوقتي. جرّب كمان شوية.',
    ar: 'خدمة آبل لا تستجيب حاليًا. حاول بعد قليل.',
    en: 'Apple is not answering right now. Try again shortly.',
  },
  PHONE_AUTH_OFF: {
    'ar-EG': 'تسجيل الدخول برقم الموبايل مش متاح دلوقتي.',
    ar: 'تسجيل الدخول برقم الهاتف غير متاح حاليًا.',
    en: 'Phone sign-in is unavailable.',
  },
  PHONE_AUTH_UNAVAILABLE: {
    'ar-EG':
      'مش قادرين نبعت الكود دلوقتي. جرب تاني بعد شوية أو سجّل بطريقة تانية.',
    ar: 'تعذّر إرسال الرمز حاليًا. حاول لاحقًا أو سجّل بطريقة أخرى.',
    en: 'We cannot send a code right now. Try again shortly or sign in another way.',
  },
  PHONE_INVALID: {
    'ar-EG': 'رقم الموبايل مش صحيح.',
    ar: 'رقم الهاتف غير صحيح.',
    en: 'This is not a valid mobile number.',
  },
  PHONE_COUNTRY_UNSUPPORTED: {
    'ar-EG': 'التسجيل برقم الموبايل مش متاح لبلد الرقم ده.',
    ar: 'التسجيل برقم الهاتف غير متاح لبلد هذا الرقم.',
    en: "Phone sign-in is not available for this number's country.",
  },
  PHONE_UNREACHABLE: {
    'ar-EG':
      'مش قادرين نبعت كود للرقم ده. اتأكد من الرقم أو سجّل بطريقة تانية.',
    ar: 'تعذّر إرسال رمز إلى هذا الرقم. تأكد من الرقم أو سجّل بطريقة أخرى.',
    en: 'We could not send a code to this number. Check the number, or sign in another way.',
  },
  PHONE_CODE_COOLDOWN: {
    'ar-EG': 'استنى {seconds} ثانية قبل ما تطلب كود جديد.',
    ar: 'انتظر {seconds} ثانية قبل طلب رمز جديد.',
    en: 'Wait {seconds} second(s) before asking for another code.',
  },
  PHONE_CODE_LIMIT: {
    'ar-EG': 'طلبت أكواد كتير النهارده. جرب تاني بكرة أو سجّل بطريقة تانية.',
    ar: 'طلبت رموزًا كثيرة اليوم. حاول غدًا أو سجّل بطريقة أخرى.',
    en: 'Too many codes requested today. Try again tomorrow or sign in another way.',
  },
});
