import { defineMessages } from '../translator';

/** Dispute verdict reasons when the AI referee is not consulted. */
export const referee = defineMessages({
  already_accepted: {
    'ar-EG': 'الإجابة دي مقبولة أصلًا.',
    ar: 'هذه الإجابة مقبولة مسبقًا.',
    en: 'This answer is already accepted.',
  },
  no_match: {
    'ar-EG': 'مفيش تطابق مع الإجابة الصح.',
    ar: 'لا يوجد تطابق مع الإجابة الصحيحة.',
    en: 'No match with the correct answer.',
  },
  near_miss: {
    'ar-EG': 'قريبة جدًا من الإجابة الصح.',
    ar: 'قريبة جدًا من الإجابة الصحيحة.',
    en: 'A near miss of the correct answer.',
  },
  accepted: { 'ar-EG': 'مقبولة.', ar: 'مقبولة.', en: 'Accepted.' },
  rejected: { 'ar-EG': 'مرفوضة.', ar: 'مرفوضة.', en: 'Rejected.' },
});
