import { defineMessages } from '../../translator';

/** Uploads, speech, recognition and the AI provider. */
export const mediaErrors = defineMessages({
  MEDIA_UNAVAILABLE: {
    'ar-EG': 'رفع الملفات مش متاح دلوقتي.',
    ar: 'رفع الملفات غير متاح حاليًا.',
    en: 'Media storage is not configured.',
  },
  UPLOAD_MISSING: {
    'ar-EG': 'الملف لسه ماترفعش؛ ارفعه على uploadUrl الأول.',
    ar: 'لم يُرفع الملف بعد؛ ارفعه إلى uploadUrl أولًا.',
    en: 'Upload not found; PUT the file to uploadUrl first.',
  },
  SPEECH_UNAVAILABLE: {
    'ar-EG': 'خدمة الصوت مش متاحة دلوقتي.',
    ar: 'خدمة الصوت غير متاحة حاليًا.',
    en: 'Speech is unavailable right now.',
  },
  AI_UNAVAILABLE: {
    'ar-EG':
      'ميزات الذكاء الاصطناعي مش متاحة مؤقتًا، المشكلة عندنا، جرب تاني بعد شوية.',
    ar: 'ميزات الذكاء الاصطناعي غير متاحة مؤقتًا، الخلل من جهتنا، حاول لاحقًا.',
    en: 'AI features are temporarily unavailable. This is on our side; please try again shortly.',
  },
  MEDIA_NOT_FOUND: {
    'ar-EG': 'الملف ده مش موجود.',
    ar: 'هذا الملف غير موجود.',
    en: 'Media not found.',
  },
  NOT_MEDIA_OWNER: {
    'ar-EG': 'الملف ده مش بتاعك.',
    ar: 'هذا الملف ليس ملكك.',
    en: 'This media is not yours.',
  },
  UNSUPPORTED_MIME: {
    'ar-EG': 'نوع الملف {mime} مش مدعوم كـ {kind}.',
    ar: 'نوع الملف {mime} غير مدعوم كـ {kind}.',
    en: 'Unsupported {kind} type {mime}.',
  },
  FILE_TOO_LARGE: {
    'ar-EG': 'الملف أكبر من المسموح (الحد الأقصى {maxMb} ميجابايت).',
    ar: 'الملف أكبر من الحد المسموح (الحد الأقصى {maxMb} ميغابايت).',
    en: 'File too large (max {maxMb} MB).',
  },
  NOT_AN_IMAGE: {
    'ar-EG': 'الملف ده مش صورة.',
    ar: 'هذا الملف ليس صورة.',
    en: 'This media is not an image.',
  },
  MEDIA_NOT_READY: {
    'ar-EG': 'الصورة لسه مش جاهزة.',
    ar: 'الصورة ليست جاهزة بعد.',
    en: 'This media is not ready yet.',
  },
  UPLOAD_TOKEN_INVALID: {
    'ar-EG': 'رابط الرفع مش صالح أو انتهى، اطلب رابط جديد.',
    ar: 'رابط الرفع غير صالح أو منتهٍ، اطلب رابطًا جديدًا.',
    en: 'Upload token invalid or expired; request a new upload.',
  },
  UPLOAD_BODY_EMPTY: {
    'ar-EG': 'الملف المرفوع فاضي.',
    ar: 'الملف المرفوع فارغ.',
    en: 'The uploaded body is empty.',
  },
  UPLOAD_BODY_TOO_LARGE: {
    'ar-EG': 'حجم الملف أكبر من اللي اتسجل عند الطلب.',
    ar: 'حجم الملف أكبر مما صُرّح به عند الطلب.',
    en: 'The uploaded body is larger than declared.',
  },
});
