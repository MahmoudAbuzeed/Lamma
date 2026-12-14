import { defineMessages } from '../translator';

/** Human-readable bodies of successful auth responses. */
export const auth = defineMessages({
  registered: {
    'ar-EG': 'تم التسجيل. فعّل إيميلك بالكود اللي بعتناه لك.',
    ar: 'تم التسجيل بنجاح. فعّل بريدك بالرمز الذي أرسلناه إليك.',
    en: 'Registration successful. Verify your email with the code we sent.',
  },
  otp_resent: {
    'ar-EG': 'لو الحساب موجود، بعتنا كود جديد.',
    ar: 'إن كان الحساب موجودًا، فقد أرسلنا رمزًا جديدًا.',
    en: 'If an account exists, a new code has been sent.',
  },
  email_already_verified: {
    'ar-EG': 'الإيميل مفعّل أصلًا.',
    ar: 'البريد الإلكتروني مُفعّل بالفعل.',
    en: 'Email is already verified.',
  },
  email_unverified_code_sent: {
    'ar-EG': 'الإيميل مش مفعّل. بعتنا لك كود جديد.',
    ar: 'البريد الإلكتروني غير مُفعّل. أرسلنا إليك رمزًا جديدًا.',
    en: 'Email not verified. A new code has been sent.',
  },
  reset_code_sent: {
    'ar-EG': 'لو الحساب موجود، بعتنا كود إعادة التعيين.',
    ar: 'إن كان الحساب موجودًا، فقد أرسلنا رمز إعادة التعيين.',
    en: 'If an account exists, a reset code has been sent.',
  },
  password_updated: {
    'ar-EG': 'الباسورد اتحدث.',
    ar: 'تم تحديث كلمة المرور.',
    en: 'Password updated.',
  },
  phone_code_sent_whatsapp: {
    'ar-EG': 'بعتنا لك كود على واتساب.',
    ar: 'أرسلنا إليك رمزًا عبر واتساب.',
    en: 'We sent you a code on WhatsApp.',
  },
  phone_code_sent_sms: {
    'ar-EG': 'بعتنا لك كود في رسالة SMS.',
    ar: 'أرسلنا إليك رمزًا في رسالة نصية.',
    en: 'We sent you a code by text message.',
  },
});
