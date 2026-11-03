import { defineMessages } from '../translator';

/** Notification titles and bodies, rendered in the recipient's locale. */
export const push = defineMessages({
  fallback_friend: { 'ar-EG': 'صاحبك', ar: 'صديقك', en: 'Your friend' },
  fallback_someone: { 'ar-EG': 'حد', ar: 'شخص ما', en: 'Someone' },
  'invite.title': {
    'ar-EG': '{name} عزمك على أوضة',
    ar: '{name} دعاك إلى غرفة',
    en: '{name} invited you to a room',
  },
  'invite.body': { 'ar-EG': 'تعال العب', ar: 'تعال والعب', en: 'Come play' },
  'room_opened_by_friend.title': {
    'ar-EG': '{name} فتح أوضة',
    ar: '{name} فتح غرفة',
    en: '{name} opened a room',
  },
  'room_opened_by_friend.body': {
    'ar-EG': 'تعال العب معاه',
    ar: 'تعال والعب معه',
    en: 'Come play with them',
  },
  'friend_request.title': {
    'ar-EG': '{name} عايز يصاحبك',
    ar: '{name} يريد إضافتك صديقًا',
    en: '{name} wants to be your friend',
  },
  'friend_request.body': {
    'ar-EG': 'افتح التطبيق للرد',
    ar: 'افتح التطبيق للرد',
    en: 'Open the app to respond',
  },
  'friend_accepted.title': {
    'ar-EG': '{name} قبل صداقتك',
    ar: '{name} قبل طلب صداقتك',
    en: '{name} accepted your friend request',
  },
  'friend_accepted.body': {
    'ar-EG': 'افتحوا أوضة والعبوا',
    ar: 'افتحا غرفة والعبا معًا',
    en: 'Open a room and play',
  },
  'friend_joined_app.title': {
    'ar-EG': '{name} انضم من لينكك',
    ar: '{name} انضم عبر رابطك',
    en: '{name} joined from your link',
  },
  'friend_joined_app.body': {
    'ar-EG': 'بقيتوا أصحاب',
    ar: 'أصبحتما صديقين',
    en: "You're now friends",
  },
  'pack_ready.title': {
    'ar-EG': 'باقتك جاهزة',
    ar: 'باقتك جاهزة',
    en: 'Your pack is ready',
  },
  'pack_ready.body': {
    'ar-EG': 'باقة «{title}» مستنياك تلعبها',
    ar: 'باقة «{title}» جاهزة للعب',
    en: '“{title}” is ready to play',
  },
  'pack_failed.title': {
    'ar-EG': 'معرفناش نجهّز الباقة',
    ar: 'تعذّر تجهيز الباقة',
    en: 'Your pack could not be built',
  },
  'pack_failed.body': {
    'ar-EG': 'جرّب تاني بعد شوية',
    ar: 'حاول مرة أخرى بعد قليل',
    en: 'Try again in a little while',
  },
  'match_starting.title': {
    'ar-EG': 'المباراة هتبدأ',
    ar: 'المباراة على وشك البدء',
    en: 'Match starting',
  },
  'match_starting.body': {
    'ar-EG': 'ادخل الأوضة دلوقتي',
    ar: 'ادخل الغرفة الآن',
    en: 'Join the room now',
  },
});
