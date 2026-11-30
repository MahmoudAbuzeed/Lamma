import { defineMessages } from '../translator';

/**
 * Daily mission titles, by mission slug. A mission that counts plays counts
 * finished ones only (a given-up play moves nothing), so those titles say so.
 */
export const missions = defineMessages({
  'play-3': {
    'ar-EG': 'خلّص 3 كويزات',
    ar: 'أكمل 3 اختبارات',
    en: 'Finish 3 quizzes',
  },
  'perfect-1': {
    'ar-EG': 'خلّص كويز من غير ولا غلطة',
    ar: 'أكمل اختبارًا دون أي خطأ',
    en: 'Finish a quiz without a mistake',
  },
  'live-1': {
    'ar-EG': 'العب ماتش لايف مع صحابك',
    ar: 'العب مباراة مباشرة مع أصدقائك',
    en: 'Play one live match',
  },
  'showdown-win': {
    'ar-EG': 'اكسب تحدّي',
    ar: 'افز في تحدٍّ',
    en: 'Win a Showdown',
  },
  'geo-2': {
    'ar-EG': 'خلّص كويزين جغرافيا',
    ar: 'أكمل اختبارين في الجغرافيا',
    en: 'Finish 2 geography quizzes',
  },
  'sports-2': {
    'ar-EG': 'خلّص كويزين رياضة',
    ar: 'أكمل اختبارين في الرياضة',
    en: 'Finish 2 sports quizzes',
  },
  'comment-1': {
    'ar-EG': 'اكتب تعليق على كويز',
    ar: 'اكتب تعليقًا على اختبار',
    en: 'Comment on a quiz',
  },
});
