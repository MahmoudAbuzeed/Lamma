import { defineMessages } from '../../translator';

/** Rooms, matches, Showdown, audio/video, social. */
export const liveErrors = defineMessages({
  INVALID_ROOM_SETTINGS: {
    'ar-EG': 'إعدادات الروم مش صحيحة.',
    ar: 'إعدادات الغرفة غير صالحة.',
    en: 'Invalid room settings.',
  },
  ROOM_SIZE_PLAN: {
    'ar-EG': 'الروم بياخد لحد {max} لاعيبة على خطتك الحالية.',
    ar: 'تقتصر الغرف على {max} لاعبين في خطتك الحالية.',
    en: 'Rooms are limited to {max} players on your plan.',
  },
  ROOMS_OFF: {
    'ar-EG': 'الرومات مش متاحة دلوقتي.',
    ar: 'الغرف غير متاحة حاليًا.',
    en: 'Rooms are unavailable.',
  },
  PUBLIC_ROOMS_OFF: {
    'ar-EG': 'الرومات العامة مش متاحة دلوقتي.',
    ar: 'الغرف العامة غير متاحة حاليًا.',
    en: 'Public rooms are unavailable.',
  },
  RIDDLES_OFF: {
    'ar-EG': 'الفوازير مش متاحة دلوقتي.',
    ar: 'الفوازير غير متاحة حاليًا.',
    en: 'The riddles are unavailable.',
  },
  RIDDLE_LOCKED: {
    'ar-EG': 'الفزورة دي لسه ما نزلتش.',
    ar: 'لم تُفتح هذه الفزورة بعد.',
    en: 'This riddle is not open yet.',
  },
  RIDDLE_ANSWER_INVALID: {
    'ar-EG': 'الإجابة ما وصلتش صح، جرّب تاني.',
    ar: 'لم تصل الإجابة بشكل صحيح، حاول مرة أخرى.',
    en: 'That answer did not come through. Try again.',
  },
  RIDDLES_STARTED: {
    'ar-EG': 'في ناس جاوبت خلاص، فمعاد أول ليلة ما ينفعش يتغير.',
    ar: 'أجاب بعض اللاعبين بالفعل، فلا يمكن تغيير موعد الليلة الأولى.',
    en: 'Players have already answered, so the first night cannot move.',
  },
  ROOM_LOBBY_OFF: {
    'ar-EG': 'قايمة الرومات مش متاحة دلوقتي.',
    ar: 'قائمة الغرف غير متاحة حاليًا.',
    en: 'The rooms list is unavailable.',
  },
  ROOM_NOT_LISTED: {
    'ar-EG': 'الروم ده مش بيستقبل طلبات دخول، محتاج دعوة.',
    ar: 'هذه الغرفة لا تستقبل طلبات انضمام، وتحتاج إلى دعوة.',
    en: 'This room takes no join requests; it needs an invite.',
  },
  JOIN_REQUEST_NOT_NEEDED: {
    'ar-EG': 'الروم ده عام، ادخل على طول.',
    ar: 'هذه الغرفة عامة، يمكنك الدخول مباشرة.',
    en: 'This room is public; join it directly.',
  },
  ALREADY_IN_ROOM: {
    'ar-EG': 'إنت في الروم ده بالفعل.',
    ar: 'أنت في هذه الغرفة بالفعل.',
    en: 'You are already in this room.',
  },
  JOIN_REQUEST_COOLDOWN: {
    'ar-EG': 'الهوست رفض طلبك. استنى {minutes} دقيقة قبل ما تطلب تاني.',
    ar: 'رفض المضيف طلبك. انتظر {minutes} دقيقة قبل أن تطلب مرة أخرى.',
    en: 'The host declined your request. Wait {minutes} minute(s) before asking again.',
  },
  JOIN_REQUEST_NOT_FOUND: {
    'ar-EG': 'طلب الدخول ده مش موجود أو اتقفل.',
    ar: 'طلب الانضمام هذا غير موجود أو تم إغلاقه.',
    en: 'This join request was not found or is closed.',
  },
  ROOM_PRIVATE: {
    'ar-EG': 'الروم ده خاص، محتاج دعوة.',
    ar: 'هذه الغرفة خاصة وتحتاج إلى دعوة.',
    en: 'This room is private.',
  },
  ROOM_UNAVAILABLE: {
    'ar-EG': 'مش هتقدر تدخل الروم ده.',
    ar: 'لا يمكنك الانضمام إلى هذه الغرفة.',
    en: "You can't join this room.",
  },
  ROOM_FULL: {
    'ar-EG': 'الروم كامل.',
    ar: 'الغرفة ممتلئة.',
    en: 'Room is full.',
  },
  NOT_HOST: {
    'ar-EG': 'الهوست بس اللي يقدر يعمل كده.',
    ar: 'المضيف فقط من يمكنه ذلك.',
    en: 'Host only.',
  },
  MATCH_RUNNING: {
    'ar-EG': 'في ماتش شغال دلوقتي.',
    ar: 'هناك مباراة جارية بالفعل.',
    en: 'A match is already running.',
  },
  REACTIONS_OFF: {
    'ar-EG': 'صاحب الروم قافل الرمي دلوقتي.',
    ar: 'أوقف صاحب الغرفة التفاعلات الآن.',
    en: 'Reactions are off in this room.',
  },
  NO_PLAYERS: {
    'ar-EG': 'مفيش لاعيبة متصلين.',
    ar: 'لا يوجد لاعبون متصلون.',
    en: 'No connected players.',
  },
  BOARD_OFF: {
    'ar-EG': 'اللعبة دي مش متاحة دلوقتي.',
    ar: 'هذه اللعبة غير متاحة حاليًا.',
    en: 'This game is unavailable.',
  },
  BOARD_PLAYERS: {
    'ar-EG': 'اللعبة دي محتاجة لاعبين على الأقل.',
    ar: 'تحتاج هذه اللعبة إلى لاعبَين على الأقل.',
    en: 'This game needs at least two players.',
  },
  BOARD_PLAY_OVER: {
    'ar-EG': 'اللعبة دي خلصت، ابدأ واحدة جديدة.',
    ar: 'انتهت هذه اللعبة، ابدأ لعبة جديدة.',
    en: 'This game is over, start a new one.',
  },
  EVENING_OFF: {
    'ar-EG': 'السهرة مش متاحة دلوقتي.',
    ar: 'السهرة غير متاحة حاليًا.',
    en: 'Game night is unavailable.',
  },
  EVENING_OVER: {
    'ar-EG': 'السهرة دي خلصت.',
    ar: 'انتهت هذه السهرة.',
    en: 'This game night is over.',
  },
  OCCASION_KIT_NEEDED: {
    'ar-EG': 'محتاج «طقم المناسبة» عشان تجهّز الباكدج ده.',
    ar: 'تحتاج إلى «طقم المناسبة» لتجهيز هذه الباقة.',
    en: 'Dressing this pack takes an occasion kit.',
  },
  OCCASION_PRIVATE_ONLY: {
    'ar-EG': 'باكدج المناسبة بيفضل خاص، عشان فيه صور ناس.',
    ar: 'تبقى باقة المناسبة خاصة، لأن فيها صور أشخاص.',
    en: 'An occasion pack stays private: it holds pictures of people.',
  },
  DECOR_NOT_FOUND: {
    'ar-EG': 'الحاجة دي مش موجودة في المحل.',
    ar: 'هذا الشيء غير موجود في المتجر.',
    en: 'This is not in the shop.',
  },
  DECOR_NOT_OWNED: {
    'ar-EG': 'لازم تاخدها من المحل الأول.',
    ar: 'عليك أن تحصل عليها من المتجر أولًا.',
    en: 'Get it from the shop first.',
  },
  NOT_ENOUGH_COINS: {
    'ar-EG': 'الكوينز مش كفاية. محتاج {price}.',
    ar: 'العملات لا تكفي. تحتاج إلى {price}.',
    en: 'Not enough coins. It costs {price}.',
  },
  DARE_NOT_FOUND: {
    'ar-EG': 'التحدّي ده مش موجود.',
    ar: 'هذا التحدي غير موجود.',
    en: 'This dare was not found.',
  },
  DARE_OVER: {
    'ar-EG': 'التحدّي ده خلص وقته.',
    ar: 'انتهى وقت هذا التحدي.',
    en: 'This dare has run out.',
  },
  DARE_OWN: {
    'ar-EG': 'ده التحدّي بتاعك. ابعته لصاحبك يلعبه.',
    ar: 'هذا تحديك. أرسله إلى صديقك ليلعبه.',
    en: 'This is your own dare. Send it to a friend to play.',
  },
  DARE_ANSWERED: {
    'ar-EG': 'لعبت التحدّي ده قبل كده، وأول مرة هي اللي بتتحسب.',
    ar: 'لعبت هذا التحدي من قبل، والمحاولة الأولى هي التي تُحسب.',
    en: 'You have played this dare already, and only the first go counts.',
  },
  DARE_NOT_POSSIBLE: {
    'ar-EG': 'الجولة دي مينفعش تتبعت تحدّي. العب واحدة جديدة وابعتها.',
    ar: 'لا يمكن إرسال هذه الجولة كتحدٍّ. العب جولة جديدة وأرسلها.',
    en: 'This round cannot be sent as a dare. Play a new one and send it.',
  },
  AFLAM_OFF: {
    'ar-EG': 'لعبة أفلام مش متاحة دلوقتي.',
    ar: 'لعبة أفلام غير متاحة حاليًا.',
    en: 'Aflam is unavailable.',
  },
  AFLAM_TEAMS: {
    'ar-EG': 'كل فريق محتاج لاعبين على الأقل.',
    ar: 'يحتاج كل فريق إلى لاعبَين على الأقل.',
    en: 'Each team needs at least two players.',
  },
  AFLAM_NEEDS_VIDEO: {
    'ar-EG': 'لعبة أفلام محتاجة روم الفيديو فيه شغال.',
    ar: 'تحتاج لعبة أفلام إلى غرفة يعمل فيها الفيديو.',
    en: 'Aflam needs a room with video on.',
  },
  TEAMS_OFF: {
    'ar-EG': 'لعب الفرق مش متاح دلوقتي.',
    ar: 'لعب الفرق غير متاح حاليًا.',
    en: 'Team play is unavailable.',
  },
  TEAM_EMPTY: {
    'ar-EG': 'كل فريق محتاج لاعب واحد على الأقل موجود في الروم.',
    ar: 'يحتاج كل فريق إلى لاعب واحد على الأقل حاضر في الغرفة.',
    en: 'Each team needs at least one player who is in the room.',
  },
  NOT_CAPTAIN: {
    'ar-EG': 'الكابتن أو صاحب الروم بس اللي يقدر يعمل كده.',
    ar: 'هذا متاح لقائد الفريق أو لصاحب الغرفة فقط.',
    en: 'Only the team captain or the host can do that.',
  },
  SHOWDOWN_OFF: {
    'ar-EG': 'شو داون مش متاح دلوقتي.',
    ar: 'شو داون غير متاح حاليًا.',
    en: 'Showdown is unavailable.',
  },
  LIVEKIT_OFF: {
    'ar-EG': 'الصوت والفيديو مش متاحين.',
    ar: 'الصوت والفيديو غير متاحين.',
    en: 'Audio/video is not configured.',
  },
  ROOM_NOT_FOUND: {
    'ar-EG': 'الروم ده مش موجود أو اتقفل.',
    ar: 'هذه الغرفة غير موجودة أو أُغلقت.',
    en: 'Room not found.',
  },
  ROOM_NOT_REPORTED: {
    'ar-EG': 'محدش يقدر يشوف الروم ده غير لو اتبلّغ عنه.',
    ar: 'لا يمكن مشاهدة هذه الغرفة إلا إذا أُبلغ عنها.',
    en: 'A room can be watched only after a report about it.',
  },
  ROOM_CODE_UNAVAILABLE: {
    'ar-EG': 'معرفناش نعمل كود للروم، جرب تاني.',
    ar: 'تعذّر إنشاء رمز للغرفة، حاول مجددًا.',
    en: 'Could not allocate a room code.',
  },
  PINNED_ROOMS_LIMIT: {
    'ar-EG': 'تقدر تثبّت {max} رومات بس. شيل واحد الأول.',
    ar: 'يمكنك تثبيت {max} غرف فقط. أزل تثبيت غرفة أولًا.',
    en: 'You can pin {max} rooms. Unpin one first.',
  },
  ROOM_NOT_PINNED: {
    'ar-EG': 'الروم ده مش متثبّت.',
    ar: 'هذه الغرفة غير مثبّتة.',
    en: 'This room is not pinned.',
  },
  NOT_ROOM_OWNER: {
    'ar-EG': 'صاحب الروم بس هو اللي يقدر يعمل كده.',
    ar: 'صاحب الغرفة وحده يستطيع فعل ذلك.',
    en: 'Only the owner of the room can do that.',
  },
  ROOM_CALL_COOLDOWN: {
    'ar-EG': 'لسه منادي على الناس من شوية. جرّب تاني بعد {minutes} دقيقة.',
    ar: 'نوديَ على الجميع قبل قليل. حاول مجددًا بعد {minutes} دقيقة.',
    en: 'Everyone was called a moment ago. Try again in {minutes} min.',
  },
  CANNOT_KICK_SELF: {
    'ar-EG': 'عشان تخرج من الروم بتاعك استخدم "خروج".',
    ar: 'لمغادرة غرفتك استخدم "مغادرة".',
    en: 'Use leave to exit your own room.',
  },
  JOIN_ROOM_FIRST: {
    'ar-EG': 'ادخل الروم الأول.',
    ar: 'انضم إلى الغرفة أولًا.',
    en: 'Join the room first.',
  },
  INVITE_EXPIRED: {
    'ar-EG': 'الدعوة دي انتهت أو مش صالحة.',
    ar: 'انتهت صلاحية هذه الدعوة أو أنها غير صالحة.',
    en: 'This invite has expired or is invalid.',
  },
  OWN_INVITE_LINK: {
    'ar-EG': 'ده لينك الدعوة بتاعك انت.',
    ar: 'هذا رابط الدعوة الخاص بك.',
    en: 'That is your own invite link.',
  },
  QUIZ_VERSION_MISSING: {
    'ar-EG': 'النسخة المنشورة من الكويز مش موجودة.',
    ar: 'النسخة المنشورة من الاختبار غير موجودة.',
    en: 'The published quiz version is missing.',
  },
  MATCH_NOT_FOUND: {
    'ar-EG': 'الماتش ده مش موجود أو خلص.',
    ar: 'هذه المباراة غير موجودة أو انتهت.',
    en: 'Match not found.',
  },
  SHOWDOWN_QUIZ_UNAVAILABLE: {
    'ar-EG': 'الكويز ده مش متاح في شو داون.',
    ar: 'هذا الاختبار غير متاح في شو داون.',
    en: 'This quiz is not available for Showdown.',
  },
  SHOWDOWN_NO_QUIZZES: {
    'ar-EG': 'مفيش كويزات متاحة لشو داون دلوقتي.',
    ar: 'لا توجد اختبارات متاحة لشو داون حاليًا.',
    en: 'No quizzes are available for Showdown right now.',
  },
  CANNOT_FRIEND_SELF: {
    'ar-EG': 'ده انت! مينفعش تضيف نفسك.',
    ar: 'هذا أنت! لا يمكنك إضافة نفسك.',
    en: 'You cannot add yourself.',
  },
  USER_BLOCKED: {
    'ar-EG': 'الإجراء ده مش ممكن مع المستخدم ده.',
    ar: 'هذا الإجراء غير ممكن مع هذا المستخدم.',
    en: 'This action is not possible with this user.',
  },
  FRIEND_REQUEST_NOT_FOUND: {
    'ar-EG': 'طلب الصداقة ده مش موجود.',
    ar: 'طلب الصداقة هذا غير موجود.',
    en: 'Friend request not found.',
  },
  HEAD_TO_HEAD_EMPTY: {
    'ar-EG': 'مفيش نتيجة بينكم تتصفّر لسه.',
    ar: 'لا توجد نتيجة بينكما لتصفيرها بعد.',
    en: 'There is no score between you to reset yet.',
  },
});
