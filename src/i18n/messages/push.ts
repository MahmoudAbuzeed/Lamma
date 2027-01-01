import { defineMessages } from '../translator';

/** Notification titles and bodies, rendered in the recipient's locale. */
export const push = defineMessages({
  fallback_friend: { 'ar-EG': 'صاحبك', ar: 'صديقك', en: 'Your friend' },
  fallback_someone: { 'ar-EG': 'حد', ar: 'شخص ما', en: 'Someone' },
  'invite.title': {
    'ar-EG': '{name} عزمك على روم',
    ar: '{name} دعاك إلى غرفة',
    en: '{name} invited you to a room',
  },
  'invite.body': { 'ar-EG': 'تعال العب', ar: 'تعال والعب', en: 'Come play' },
  'room_opened_by_friend.title': {
    'ar-EG': '{name} فتح روم',
    ar: '{name} فتح غرفة',
    en: '{name} opened a room',
  },
  'room_opened_by_friend.body': {
    'ar-EG': 'تعال العب معاه',
    ar: 'تعال والعب معه',
    en: 'Come play with them',
  },
  'room_call.title': {
    'ar-EG': '{name} مستنيك في {room}',
    ar: '{name} ينتظرك في {room}',
    en: '{name} is waiting in {room}',
  },
  'room_call.body': {
    'ar-EG': 'عايز يلعب دلوقتي. ادخل على طول.',
    ar: 'يريد اللعب الآن. ادخل مباشرة.',
    en: 'They want to play now. Tap to join.',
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
    'ar-EG': 'افتحوا روم والعبوا',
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
  'quiz_approved.title': {
    'ar-EG': 'الباكدج بتاعك اتنشر',
    ar: 'نُشرت حزمتك',
    en: 'Your pack is public',
  },
  'quiz_approved.body': {
    'ar-EG': '«{title}» بقت ظاهرة لكل لاعيبة لمّة',
    ar: '«{title}» أصبحت متاحة لكل لاعبي لمّة',
    en: 'Every Lamma player can now play “{title}”',
  },
  'quiz_declined.title': {
    'ar-EG': 'الباكدج متنشرش',
    ar: 'لم تُنشر حزمتك',
    en: 'Your pack was not made public',
  },
  'quiz_declined.body': {
    'ar-EG': '«{title}» لسه بتاعتك تلعبها مع صحابك',
    ar: '«{title}» ما زالت لك تلعبها مع أصدقائك',
    en: '“{title}” is still yours to play with friends',
  },
  'moderation_warning.title': {
    'ar-EG': 'رسالة من فريق لمّة',
    ar: 'رسالة من فريق لمّة',
    en: 'A message from the Lamma team',
  },
  'moderation_warning.body': {
    'ar-EG': 'افتح التطبيق واقراها',
    ar: 'افتح التطبيق لقراءتها',
    en: 'Open the app to read it',
  },
  'join_request.title': {
    'ar-EG': '{name} عايز يدخل الروم',
    ar: '{name} يطلب الانضمام إلى الغرفة',
    en: '{name} asks to join your room',
  },
  'join_request.body': {
    'ar-EG': 'وافق أو ارفض من الروم',
    ar: 'اقبل الطلب أو ارفضه من الغرفة',
    en: 'Approve or decline from the room',
  },
  'join_request_approved.title': {
    'ar-EG': 'الهوست وافق على طلبك',
    ar: 'وافق المضيف على طلبك',
    en: 'The host let you in',
  },
  'join_request_approved.body': {
    'ar-EG': 'ادخل الروم دلوقتي',
    ar: 'ادخل الغرفة الآن',
    en: 'Join the room now',
  },
  'head_to_head_reset_request.title': {
    'ar-EG': '{name} عايز يصفّر النتيجة بينكم',
    ar: '{name} يريد تصفير النتيجة بينكما',
    en: '{name} wants to reset the score between you',
  },
  'head_to_head_reset_request.body': {
    'ar-EG': 'وافق أو ارفض من التطبيق',
    ar: 'وافق أو ارفض من التطبيق',
    en: 'Agree or decline in the app',
  },
  'dare_beaten.title': {
    'ar-EG': '{name} عدّاك في تحدّيك',
    ar: '{name} تفوّق عليك في تحديك',
    en: '{name} beat your score',
  },
  'dare_beaten.body': {
    'ar-EG': 'جاب {score}، وإنت جبت {mine}.',
    ar: 'أحرز {score}، وأحرزت أنت {mine}.',
    en: 'They got {score}, you got {mine}.',
  },
  'dare_kept.title': {
    'ar-EG': '{name} لعب تحدّيك، ولسه إنت الأحسن',
    ar: '{name} لعب تحديك، وما زلت أنت الأفضل',
    en: '{name} played your dare, and you are still ahead',
  },
  'dare_kept.body': {
    'ar-EG': 'جاب {score}، وإنت جبت {mine}.',
    ar: 'أحرز {score}، وأحرزت أنت {mine}.',
    en: 'They got {score}, you got {mine}.',
  },
  'dare_tied.title': {
    'ar-EG': '{name} لعب تحدّيك واتعادلتوا',
    ar: '{name} لعب تحديك وتعادلتما',
    en: '{name} played your dare, and it is a tie',
  },
  'dare_tied.body': {
    'ar-EG': 'كل واحد جاب {score}.',
    ar: 'أحرز كلٌّ منكما {score}.',
    en: 'You both got {score}.',
  },
  'head_to_head_reset_done.title': {
    'ar-EG': '{name} وافق والنتيجة اتصفّرت',
    ar: '{name} وافق وصُفّرت النتيجة',
    en: '{name} agreed and the score is reset',
  },
  'head_to_head_reset_done.body': {
    'ar-EG': 'العدّ بينكم بيبدأ من الأول',
    ar: 'العدّ بينكما يبدأ من جديد',
    en: 'The count between you starts again',
  },
  'match_starting.title': {
    'ar-EG': 'المباراة هتبدأ',
    ar: 'المباراة على وشك البدء',
    en: 'Match starting',
  },
  'match_starting.body': {
    'ar-EG': 'ادخل الروم دلوقتي',
    ar: 'ادخل الغرفة الآن',
    en: 'Join the room now',
  },
});
