import { PrismaClient } from '@prisma/client';

interface Sub {
  slug: string;
  ar: string;
  en: string;
}
interface Cat {
  slug: string;
  ar: string;
  en: string;
  icon: string;
  subs: Sub[];
}

export const CATEGORIES: Cat[] = [
  {
    slug: 'sports',
    ar: 'رياضة',
    en: 'Sports',
    icon: '⚽',
    subs: [
      {
        slug: 'egyptian-league',
        ar: 'الدوري المصري',
        en: 'Egyptian Premier League',
      },
      { slug: 'saudi-league', ar: 'دوري روشن السعودي', en: 'Saudi Pro League' },
      {
        slug: 'football-world',
        ar: 'كرة القدم العالمية',
        en: 'World Football',
      },
      { slug: 'national-teams', ar: 'المنتخبات', en: 'National Teams' },
      { slug: 'other-sports', ar: 'رياضات أخرى', en: 'Other Sports' },
    ],
  },
  {
    slug: 'geography',
    ar: 'جغرافيا',
    en: 'Geography',
    icon: '🌍',
    subs: [
      { slug: 'egypt', ar: 'مصر', en: 'Egypt' },
      { slug: 'gulf', ar: 'الخليج', en: 'The Gulf' },
      { slug: 'arab-world', ar: 'العالم العربي', en: 'Arab World' },
      { slug: 'world', ar: 'العالم', en: 'World' },
      { slug: 'flags', ar: 'أعلام', en: 'Flags' },
      { slug: 'capitals', ar: 'عواصم', en: 'Capitals' },
    ],
  },
  {
    slug: 'music',
    ar: 'موسيقى',
    en: 'Music',
    icon: '🎵',
    subs: [
      { slug: 'arabic-classics', ar: 'الطرب', en: 'Arabic Classics' },
      { slug: 'arabic-pop', ar: 'بوب عربي', en: 'Arabic Pop' },
      { slug: 'mahraganat', ar: 'مهرجانات', en: 'Mahraganat' },
      { slug: 'khaleeji', ar: 'خليجي', en: 'Khaleeji' },
      { slug: 'western', ar: 'أجنبي', en: 'Western' },
    ],
  },
  {
    slug: 'movies',
    ar: 'أفلام',
    en: 'Movies',
    icon: '🎬',
    subs: [
      { slug: 'egyptian-cinema', ar: 'السينما المصرية', en: 'Egyptian Cinema' },
      { slug: 'arab-cinema', ar: 'سينما عربية', en: 'Arab Cinema' },
      { slug: 'hollywood', ar: 'هوليوود', en: 'Hollywood' },
      { slug: 'animation', ar: 'أنيميشن', en: 'Animation' },
      { slug: 'quotes', ar: 'إفيهات', en: 'Quotes and Lines' },
    ],
  },
  {
    slug: 'television',
    ar: 'تلفزيون',
    en: 'Television',
    icon: '📺',
    subs: [
      { slug: 'ramadan-series', ar: 'مسلسلات رمضان', en: 'Ramadan Series' },
      { slug: 'arabic-series', ar: 'مسلسلات عربية', en: 'Arabic Series' },
      { slug: 'khaleeji-series', ar: 'مسلسلات خليجية', en: 'Khaleeji Series' },
      {
        slug: 'international-series',
        ar: 'مسلسلات عالمية',
        en: 'International Series',
      },
      { slug: 'tv-shows', ar: 'برامج', en: 'TV Shows' },
    ],
  },
  {
    slug: 'history',
    ar: 'تاريخ',
    en: 'History',
    icon: '🏛️',
    subs: [
      { slug: 'ancient-egypt', ar: 'مصر القديمة', en: 'Ancient Egypt' },
      {
        slug: 'islamic-history',
        ar: 'التاريخ الإسلامي',
        en: 'Islamic History',
      },
      {
        slug: 'modern-arab',
        ar: 'التاريخ العربي الحديث',
        en: 'Modern Arab History',
      },
      { slug: 'world-history', ar: 'تاريخ العالم', en: 'World History' },
    ],
  },
  {
    slug: 'literature',
    ar: 'أدب',
    en: 'Literature',
    icon: '📚',
    subs: [
      { slug: 'arabic-poetry', ar: 'شعر عربي', en: 'Arabic Poetry' },
      { slug: 'arabic-novels', ar: 'روايات عربية', en: 'Arabic Novels' },
      { slug: 'world-literature', ar: 'أدب عالمي', en: 'World Literature' },
      { slug: 'proverbs', ar: 'أمثال', en: 'Proverbs' },
    ],
  },
  {
    slug: 'language',
    ar: 'لغة',
    en: 'Language',
    icon: '🔤',
    subs: [
      { slug: 'fusha', ar: 'الفصحى', en: 'Classical Arabic' },
      {
        slug: 'egyptian-dialect',
        ar: 'اللهجة المصرية',
        en: 'Egyptian Dialect',
      },
      { slug: 'gulf-dialects', ar: 'لهجات خليجية', en: 'Gulf Dialects' },
      { slug: 'english', ar: 'إنجليزي', en: 'English' },
      { slug: 'word-games', ar: 'ألعاب كلمات', en: 'Word Games' },
    ],
  },
  {
    slug: 'science',
    ar: 'علوم',
    en: 'Science',
    icon: '🔬',
    subs: [
      { slug: 'space', ar: 'فضاء', en: 'Space' },
      { slug: 'biology', ar: 'أحياء', en: 'Biology' },
      {
        slug: 'physics-chemistry',
        ar: 'فيزياء وكيمياء',
        en: 'Physics and Chemistry',
      },
      { slug: 'technology', ar: 'تكنولوجيا', en: 'Technology' },
      { slug: 'medicine', ar: 'طب', en: 'Medicine' },
    ],
  },
  {
    slug: 'gaming',
    ar: 'ألعاب',
    en: 'Gaming',
    icon: '🎮',
    subs: [
      { slug: 'mobile-games', ar: 'ألعاب موبايل', en: 'Mobile Games' },
      { slug: 'console-pc', ar: 'كونسول وكمبيوتر', en: 'Console and PC' },
      { slug: 'esports', ar: 'رياضات إلكترونية', en: 'Esports' },
    ],
  },
  {
    slug: 'entertainment',
    ar: 'ترفيه',
    en: 'Entertainment',
    icon: '✨',
    subs: [
      { slug: 'celebrities', ar: 'مشاهير', en: 'Celebrities' },
      { slug: 'memes', ar: 'ميمز', en: 'Memes' },
      { slug: 'social-media', ar: 'سوشيال ميديا', en: 'Social Media' },
      { slug: 'anime', ar: 'أنمي', en: 'Anime' },
    ],
  },
  {
    slug: 'religion',
    ar: 'دين',
    en: 'Religion',
    icon: '🕌',
    subs: [
      { slug: 'quran', ar: 'القرآن', en: 'Quran' },
      { slug: 'seerah', ar: 'السيرة', en: 'Seerah' },
      { slug: 'general-religion', ar: 'ثقافة دينية عامة', en: 'General' },
    ],
  },
  {
    slug: 'food',
    ar: 'طعام',
    en: 'Food',
    icon: '🍲',
    subs: [
      { slug: 'egyptian-food', ar: 'أكل مصري', en: 'Egyptian Food' },
      { slug: 'arab-cuisine', ar: 'مطبخ عربي', en: 'Arab Cuisine' },
      { slug: 'world-cuisine', ar: 'مطابخ العالم', en: 'World Cuisine' },
    ],
  },
  {
    slug: 'holidays',
    ar: 'مناسبات',
    en: 'Holidays',
    icon: '🌙',
    subs: [
      { slug: 'ramadan', ar: 'رمضان', en: 'Ramadan' },
      { slug: 'eid', ar: 'العيد', en: 'Eid' },
      { slug: 'national-days', ar: 'أعياد وطنية', en: 'National Days' },
    ],
  },
  {
    slug: 'just-for-fun',
    ar: 'للتسلية',
    en: 'Just For Fun',
    icon: '😂',
    subs: [
      { slug: 'riddles', ar: 'فوازير', en: 'Riddles' },
      { slug: 'logos', ar: 'شعارات', en: 'Logos' },
      { slug: 'emoji', ar: 'إيموجي', en: 'Emoji' },
      { slug: 'this-or-that', ar: 'ده ولا ده', en: 'This or That' },
    ],
  },
  {
    slug: 'miscellaneous',
    ar: 'متنوع',
    en: 'Miscellaneous',
    icon: '🎲',
    subs: [
      { slug: 'general-knowledge', ar: 'ثقافة عامة', en: 'General Knowledge' },
      { slug: 'business', ar: 'أعمال وشركات', en: 'Business' },
      { slug: 'cars', ar: 'سيارات', en: 'Cars' },
    ],
  },
];

export async function seedCategories(prisma: PrismaClient): Promise<void> {
  let order = 0;
  for (const cat of CATEGORIES) {
    const category = await prisma.category.upsert({
      where: { slug: cat.slug },
      update: { nameAr: cat.ar, nameEn: cat.en, icon: cat.icon, order },
      create: {
        slug: cat.slug,
        nameAr: cat.ar,
        nameEn: cat.en,
        icon: cat.icon,
        order,
      },
    });
    let subOrder = 0;
    for (const sub of cat.subs) {
      await prisma.subcategory.upsert({
        where: { categoryId_slug: { categoryId: category.id, slug: sub.slug } },
        update: { nameAr: sub.ar, nameEn: sub.en, order: subOrder },
        create: {
          categoryId: category.id,
          slug: sub.slug,
          nameAr: sub.ar,
          nameEn: sub.en,
          order: subOrder,
        },
      });
      subOrder += 1;
    }
    order += 1;
  }
  console.log(`Seeded ${CATEGORIES.length} categories`);
}
