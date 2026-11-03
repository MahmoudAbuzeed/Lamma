import { defineMessages } from '../../translator';

/** Framework-level codes: status fallbacks, validation, guards. */
export const commonErrors = defineMessages({
  BAD_REQUEST: {
    'ar-EG': 'الطلب مش صحيح.',
    ar: 'الطلب غير صالح.',
    en: 'Invalid request.',
  },
  UNAUTHORIZED: {
    'ar-EG': 'لازم تسجل دخول الأول.',
    ar: 'يجب تسجيل الدخول أولًا.',
    en: 'Sign in to continue.',
  },
  FORBIDDEN: {
    'ar-EG': 'مش مسموح لك تعمل كده.',
    ar: 'غير مسموح لك بهذا الإجراء.',
    en: 'You are not allowed to do this.',
  },
  NOT_FOUND: {
    'ar-EG': 'مش لاقيين اللي بتدور عليه.',
    ar: 'لم نعثر على ما تبحث عنه.',
    en: 'Not found.',
  },
  CONFLICT: {
    'ar-EG': 'الطلب بيتعارض مع حاجة موجودة.',
    ar: 'يتعارض الطلب مع بيانات موجودة.',
    en: 'This conflicts with something that already exists.',
  },
  PAYLOAD_TOO_LARGE: {
    'ar-EG': 'الملف أو البيانات أكبر من المسموح.',
    ar: 'حجم البيانات أكبر من المسموح.',
    en: 'The request is too large.',
  },
  RATE_LIMITED: {
    'ar-EG': 'طلبات كتير في وقت قصير، استنى شوية وجرب تاني.',
    ar: 'طلبات كثيرة في وقت قصير، انتظر قليلًا ثم حاول مجددًا.',
    en: 'Too many requests. Wait a moment and try again.',
  },
  INTERNAL: {
    'ar-EG': 'حصلت مشكلة عندنا، جرب تاني بعد شوية.',
    ar: 'حدث خطأ من جهتنا، حاول مرة أخرى لاحقًا.',
    en: 'Something went wrong on our side. Try again shortly.',
  },
  SERVICE_UNAVAILABLE: {
    'ar-EG': 'الخدمة مش متاحة دلوقتي، جرب تاني بعد شوية.',
    ar: 'الخدمة غير متاحة حاليًا، حاول لاحقًا.',
    en: 'The service is unavailable right now. Try again shortly.',
  },
  VALIDATION: {
    'ar-EG': 'في بيانات مش صحيحة في الطلب.',
    ar: 'بعض البيانات المُرسلة غير صالحة.',
    en: 'Some of the submitted data is invalid.',
  },
  ERROR: {
    'ar-EG': 'حصلت مشكلة غير متوقعة.',
    ar: 'حدث خطأ غير متوقع.',
    en: 'An unexpected error occurred.',
  },
  FEATURE_UNAVAILABLE: {
    'ar-EG': 'الميزة دي مش متاحة دلوقتي.',
    ar: 'هذه الميزة غير متاحة حاليًا.',
    en: 'This feature is currently unavailable.',
  },
  ADMIN_REQUIRED: {
    'ar-EG': 'الصفحة دي للأدمن بس.',
    ar: 'هذا الإجراء للمشرفين فقط.',
    en: 'Admin access required.',
  },
});
