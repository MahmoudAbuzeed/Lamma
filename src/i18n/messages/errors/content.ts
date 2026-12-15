import { defineMessages } from '../../translator';

/** Quizzes, studio, modes, curation, community, playlists, discovery. */
export const contentErrors = defineMessages({
  AI_DRAFTS_OFF: {
    'ar-EG': 'المسودات بالذكاء الاصطناعي مش متاحة.',
    ar: 'المسودات بالذكاء الاصطناعي غير متاحة.',
    en: 'AI drafting is unavailable.',
  },
  AI_DRAFT_INVALID: {
    'ar-EG': 'المسودة اللي طلعت مش مطابقة للشكل المطلوب، جرب تاني.',
    ar: 'المسودة الناتجة لا تطابق الشكل المطلوب، حاول مجددًا.',
    en: 'The AI draft did not match the document shape; try again.',
  },
  AI_DRAFT_QUOTA: {
    'ar-EG': 'خلصت المسودات بتاعتك النهارده ({limit} في اليوم على مستواك).',
    ar: 'استنفدت مسوداتك لهذا اليوم ({limit} يوميًا في مستواك الحالي).',
    en: 'AI drafts: {limit} per day at your current level.',
  },
  NOT_CURATOR: {
    'ar-EG': 'مش بتشرف على القسم ده.',
    ar: 'لست مشرفًا على هذا القسم.',
    en: 'You do not curate this category.',
  },
  INVALID_MODE: {
    'ar-EG': 'قواعد المود مش صحيحة.',
    ar: 'قواعد النمط غير صالحة.',
    en: 'Invalid mode rules.',
  },
  INVALID_DOCUMENT: {
    'ar-EG': 'محتوى الكويز فيه مشاكل لازم تتصلح.',
    ar: 'يحتوي الاختبار على أخطاء يجب إصلاحها.',
    en: 'The quiz document has errors.',
  },
  CONTENT_POLICY: {
    'ar-EG':
      'فيه حاجة مخالفة لقواعد محتوى لمّة. بص على الأماكن المتعلّم عليها.',
    ar: 'في المحتوى ما يخالف قواعد لمّة. راجع المواضع المشار إليها.',
    en: "This breaks Lamma's content rules. See the places marked.",
  },
  PUBLISH_QUOTA: {
    'ar-EG': 'تقدر تنشر {limit} كويزات جديدة في الشهر على مستواك الحالي.',
    ar: 'يمكنك نشر {limit} اختبارات جديدة شهريًا في مستواك الحالي.',
    en: 'You can publish {limit} new quizzes per month at your current level.',
  },
  PRIVATE_QUIZ_CAP: {
    'ar-EG': 'تقدر تحتفظ بـ {limit} باكدج خاص بس. امسح واحد أو انشره للكل.',
    ar: 'يمكنك الاحتفاظ بـ {limit} حزمة خاصة فقط. احذف واحدة أو انشرها للجميع.',
    en: 'You can keep {limit} private packs. Delete one or make it public.',
  },
  QUIZ_CURATED: {
    'ar-EG': 'الكويز ده اتختار في المختارات، ومينفعش يبقى خاص.',
    ar: 'اختير هذا الاختبار ضمن المختارات، ولا يمكن جعله خاصًا.',
    en: 'This quiz was picked by curators and cannot be made private.',
  },
  QUIZ_MODERATED: {
    'ar-EG': 'الكويز ده متخبي بعد مراجعة، ومينفعش تغيّر مين يشوفه.',
    ar: 'هذا الاختبار مخفي بعد مراجعة، ولا يمكن تغيير من يراه.',
    en: 'This quiz was hidden after a review; its visibility cannot change.',
  },
  BINGO_CARD_REQUIRED: {
    'ar-EG': 'اطلب كارت بينجو الأول وابعت الـ cardSeed مع اللعبة.',
    ar: 'اطلب بطاقة بينجو أولًا وأرسل cardSeed مع اللعبة.',
    en: 'Deal a Bingo card first and send its cardSeed with the play.',
  },
  BINGO_POOL_TOO_SMALL: {
    'ar-EG': 'الكويز ده اختياراته قليلة على كارت بينجو.',
    ar: 'خيارات هذا الاختبار قليلة جدًا لبطاقة بينجو.',
    en: 'This quiz has too few pool options for a Bingo card.',
  },
  MODE_NOT_BINGO: {
    'ar-EG': 'المود ده مش بينجو.',
    ar: 'هذا النمط ليس نمط بينجو.',
    en: 'This mode is not a Bingo mode.',
  },
  MODE_NOT_APPLICABLE: {
    'ar-EG': 'المود ده مش بينفع مع الكويز ده.',
    ar: 'هذا النمط لا يناسب هذا الاختبار.',
    en: 'This mode does not apply to this quiz.',
  },
  MODE_LIVE_ONLY: {
    'ar-EG': 'المود ده بيتلعب لايف في روم بس.',
    ar: 'هذا النمط يُلعب مباشرة داخل غرفة فقط.',
    en: 'This mode is played live in a room.',
  },
  COLLABORATOR_LIMIT: {
    'ar-EG': 'أقصى عدد مشاركين 10.',
    ar: 'الحد الأقصى للمتعاونين 10.',
    en: 'At most 10 collaborators.',
  },
  DISPUTE_LIMIT: {
    'ar-EG': 'وصلت لأقصى عدد اعتراضات النهارده.',
    ar: 'بلغت الحد اليومي للاعتراضات.',
    en: 'Daily dispute limit reached.',
  },
  NOT_TYPED: {
    'ar-EG': 'الاعتراض بس على الإجابات المكتوبة.',
    ar: 'يمكن الاعتراض على الإجابات المكتوبة فقط.',
    en: 'Only typed answers can be disputed.',
  },
  AI_PACKS_OFF: {
    'ar-EG': 'الباقات بالذكاء الاصطناعي مش متاحة.',
    ar: 'الحزم بالذكاء الاصطناعي غير متاحة.',
    en: 'AI packs are not available.',
  },
  AI_PACK_PENDING: {
    'ar-EG': 'في باقة لسه بتتجهز.',
    ar: 'هناك حزمة قيد التجهيز بالفعل.',
    en: 'A pack is already being prepared.',
  },
  PACK_NOT_FOUND: {
    'ar-EG': 'الباقة دي مش موجودة.',
    ar: 'هذه الحزمة غير موجودة.',
    en: 'Pack not found.',
  },
  CATEGORY_NOT_FOUND: {
    'ar-EG': 'التصنيف ده مش موجود.',
    ar: 'هذا التصنيف غير موجود.',
    en: 'Category not found.',
  },
  QUIZ_NOT_IN_PACK: {
    'ar-EG': 'الكويز ده مش في الباقة.',
    ar: 'هذا الكويز ليس ضمن الحزمة.',
    en: 'This quiz is not in the pack.',
  },
  STUDIO_OFF: {
    'ar-EG': 'الاستوديو مش متاح دلوقتي.',
    ar: 'الاستوديو غير متاح حاليًا.',
    en: 'The studio is currently unavailable.',
  },
  MODE_BUILDER_OFF: {
    'ar-EG': 'صانع المودات مش متاح دلوقتي.',
    ar: 'منشئ الأنماط غير متاح حاليًا.',
    en: 'The mode builder is currently unavailable.',
  },
  CATALOG_QUIZ_READONLY: {
    'ar-EG':
      'الكويز ده من الكتالوج: اتعدل في content/catalog/{slug}/quiz.json.',
    ar: 'هذا الاختبار من الكتالوج: يُعدَّل في content/catalog/{slug}/quiz.json.',
    en: 'This quiz comes from the catalogue; edit content/catalog/{slug}/quiz.json instead.',
  },
  NOT_CATALOG_QUIZ: {
    'ar-EG': 'هنا بتتعدل أسئلة الكتالوج بس؛ عدّل الكويز ده من المحرر بتاعه.',
    ar: 'تُعدَّل هنا أسئلة الكتالوج فقط؛ عدّل هذا الاختبار من محرره.',
    en: 'Only catalogue questions are edited here; edit this quiz in its own editor.',
  },
  QUESTION_NOT_FOUND: {
    'ar-EG': 'السؤال ده مش موجود.',
    ar: 'هذا السؤال غير موجود.',
    en: 'Question not found.',
  },
  QUESTION_PICTURES_FIXED: {
    'ar-EG': 'صورة السؤال مش بتتغير من هنا؛ عدّل الكلام والاختيارات بس.',
    ar: 'لا يمكن تغيير صورة السؤال هنا؛ عدّل النص والاختيارات فقط.',
    en: "A question's picture cannot change here; edit its words and choices.",
  },
  NOT_LAMMA_PACK: {
    'ar-EG':
      'الأسئلة بتتضاف وتتنقل بين باقات لمّة بس: الكتالوج والباقات اللي اتعملت باسم «لمّة».',
    ar: 'تُضاف الأسئلة وتُنقل بين باقات لمّة فقط: الكتالوج والباقات المنشأة باسم «لمّة».',
    en: "Questions are added to and moved between Lamma's own packs only: the catalogue and the packs made as Lamma.",
  },
  QUESTION_SAME_PACK: {
    'ar-EG': 'السؤال موجود في الباقة دي فعلًا.',
    ar: 'السؤال موجود في هذه الباقة بالفعل.',
    en: 'The question is already in this pack.',
  },
  QUESTION_INPUT_NOT_ALLOWED: {
    'ar-EG': 'سؤال من نوع {input} مينفعش يروح لباقة {format}.',
    ar: 'سؤال من نوع {input} لا يصلح لباقة {format}.',
    en: 'A {input} question cannot go into a {format} pack.',
  },
  QUESTION_FORMAT_FIXED: {
    'ar-EG':
      'أسئلة النوع {format} مربوطة بصورة الباقة أو خريطتها أو ترتيبها، ومش بتتنقل.',
    ar: 'أسئلة النوع {format} مرتبطة بصورة الباقة أو خريطتها أو ترتيبها، ولا تُنقل.',
    en: 'Questions of a {format} pack belong to its picture, map, grid or order and cannot leave it.',
  },
  CONTENT_NEEDS_READING: {
    'ar-EG':
      'فيه كلمات محتاجة حد يراجعها: بص على الأماكن المتعلّم عليها، ولو مناسبة أكّد إنها تفضل.',
    ar: 'بعض الكلمات تحتاج إلى حكم قارئ: راجع المواضع المشار إليها، وأكّد إبقاءها إن كانت مناسبة.',
    en: "Some words need a reader's judgement: read the places marked and confirm to keep them.",
  },
  DAILY_DAY_STARTED: {
    'ar-EG': 'اليوم ده بدأ خلاص؛ غيّر كويز يوم جاي.',
    ar: 'هذا اليوم بدأ بالفعل؛ غيّر اختبار يوم قادم.',
    en: 'That day has started; change an upcoming day instead.',
  },
  DAILY_NOT_PREMIUM: {
    'ar-EG': 'كويز اليوم للكل: اختار باقة مش مميزة.',
    ar: 'اختبار اليوم للجميع: اختر باقة غير مميزة.',
    en: 'The Daily quiz is for everyone: pick a pack that is not premium.',
  },
  QUIZ_IS_DAILY: {
    'ar-EG': 'الباقة دي كويز يوم {day}: غيّر كويز اليوم ده الأول.',
    ar: 'هذه الباقة اختبار يوم {day}: غيّر اختبار ذلك اليوم أولًا.',
    en: 'This pack is the Daily quiz of {day}: change that day first.',
  },
  QUIZ_NOT_LISTED: {
    'ar-EG': 'الكويز لازم يكون منشور للكل الأول.',
    ar: 'يجب أن يكون الاختبار منشورًا للجميع أولًا.',
    en: 'The quiz must be published for everyone first.',
  },
  QUIZ_NOT_FOUND: {
    'ar-EG': 'الكويز ده مش موجود.',
    ar: 'هذا الاختبار غير موجود.',
    en: 'Quiz not found.',
  },
  QUIZ_VERSION_NOT_FOUND: {
    'ar-EG': 'النسخة دي من الكويز مش موجودة.',
    ar: 'هذه النسخة من الاختبار غير موجودة.',
    en: 'Quiz version not found.',
  },
  QUIZ_NOT_PUBLISHED: {
    'ar-EG': 'الكويز ده لسه ماتنشرش.',
    ar: 'لم يُنشر هذا الاختبار بعد.',
    en: 'This quiz is not published.',
  },
  QUIZ_ACCESS_DENIED: {
    'ar-EG': 'معندكش صلاحية على الكويز ده.',
    ar: 'ليست لديك صلاحية الوصول إلى هذا الاختبار.',
    en: 'You do not have access to this quiz.',
  },
  NOT_QUIZ_AUTHOR: {
    'ar-EG': 'صاحب الكويز بس اللي يقدر يعمل كده.',
    ar: 'مؤلف الاختبار فقط من يمكنه ذلك.',
    en: 'Only the quiz author can do this.',
  },
  NOTHING_TO_PUBLISH: {
    'ar-EG': 'مفيش مسودة تتنشر.',
    ar: 'لا توجد مسودة لنشرها.',
    en: 'Nothing to publish.',
  },
  QUIZ_HAS_NO_ITEMS: {
    'ar-EG': 'ضيف سؤال واحد على الأقل قبل النشر.',
    ar: 'أضف سؤالًا واحدًا على الأقل قبل النشر.',
    en: 'Add at least one item before publishing.',
  },
  ITEM_NOT_FOUND: {
    'ar-EG': 'السؤال ده مش موجود.',
    ar: 'هذا السؤال غير موجود.',
    en: 'Item not found.',
  },
  DUPLICATE_ANSWER: {
    'ar-EG': 'في إجابة مكررة للسؤال {itemId}.',
    ar: 'توجد إجابة مكررة للسؤال {itemId}.',
    en: 'Duplicate answer for item {itemId}.',
  },
  UNKNOWN_ITEM: {
    'ar-EG': 'السؤال {itemId} مش موجود في الكويز.',
    ar: 'السؤال {itemId} غير موجود في الاختبار.',
    en: 'Unknown item {itemId}.',
  },
  BANK_ROUND_MISMATCH: {
    'ar-EG': 'الجولة فيها {max} أسئلة بس، والإجابات المبعوتة أكتر من كده.',
    ar: 'الجولة تضم {max} أسئلة فقط، والإجابات المرسلة أكثر من ذلك.',
    en: 'A round holds {max} questions; this play answers more.',
  },
  COLLABORATOR_REF_REQUIRED: {
    'ar-EG': 'ابعت userId أو username.',
    ar: 'يلزم إرسال userId أو username.',
    en: 'userId or username is required.',
  },
  COLLABORATOR_IS_AUTHOR: {
    'ar-EG': 'انت صاحب الكويز أصلًا.',
    ar: 'أنت مؤلف الاختبار بالفعل.',
    en: 'You are the author.',
  },
  COMMENT_NOT_FOUND: {
    'ar-EG': 'التعليق ده مش موجود.',
    ar: 'هذا التعليق غير موجود.',
    en: 'Comment not found.',
  },
  NOT_COMMENT_AUTHOR: {
    'ar-EG': 'صاحب التعليق بس اللي يقدر يعمل كده.',
    ar: 'كاتب التعليق فقط من يمكنه ذلك.',
    en: 'Only the comment author can do this.',
  },
  CANNOT_RATE_OWN_QUIZ: {
    'ar-EG': 'مينفعش تقيّم الكويز بتاعك.',
    ar: 'لا يمكنك تقييم اختبارك الخاص.',
    en: 'You cannot rate your own quiz.',
  },
  NO_QUIZZES_YET: {
    'ar-EG': 'مفيش كويزات لسه.',
    ar: 'لا توجد اختبارات بعد.',
    en: 'No quizzes yet.',
  },
  CREATOR_NOT_FOUND: {
    'ar-EG': 'صانع المحتوى ده مش موجود.',
    ar: 'هذا المبدع غير موجود.',
    en: 'Creator not found.',
  },
  PLAYLIST_NOT_FOUND: {
    'ar-EG': 'القائمة دي مش موجودة.',
    ar: 'قائمة التشغيل هذه غير موجودة.',
    en: 'Playlist not found.',
  },
  NOT_PLAYLIST_AUTHOR: {
    'ar-EG': 'صاحب القائمة بس اللي يقدر يعمل كده.',
    ar: 'صاحب القائمة فقط من يمكنه ذلك.',
    en: 'Only the playlist owner can do this.',
  },
  MAP_NOT_FOUND: {
    'ar-EG': 'الخريطة دي مش موجودة.',
    ar: 'هذه الخريطة غير موجودة.',
    en: 'Map not found.',
  },
  MODE_NOT_FOUND: {
    'ar-EG': 'المود ده مش موجود.',
    ar: 'هذا النمط غير موجود.',
    en: 'Mode not found.',
  },
  NOT_MODE_AUTHOR: {
    'ar-EG': 'صاحب المود بس اللي يقدر يعمل كده.',
    ar: 'مؤلف النمط فقط من يمكنه ذلك.',
    en: 'Only the mode author can do this.',
  },
  QUIZ_NOT_PICKABLE: {
    'ar-EG': 'الكويزات المنشورة بس اللي بتتختار.',
    ar: 'يمكن اختيار الاختبارات المنشورة فقط.',
    en: 'Only published quizzes can be picked.',
  },
  SUBCATEGORY_NOT_FOUND: {
    'ar-EG': 'التصنيف الفرعي ده مش موجود.',
    ar: 'هذا التصنيف الفرعي غير موجود.',
    en: 'Subcategory not found.',
  },
  REPORT_NOT_FOUND: {
    'ar-EG': 'البلاغ ده مش موجود.',
    ar: 'هذا البلاغ غير موجود.',
    en: 'Report not found.',
  },
});
