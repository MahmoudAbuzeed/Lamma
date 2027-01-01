/**
 * Plans, day passes and the capability matrix. `price` is in EGP, and equals
 * what Paymob charges (its amounts are in piasters; a spec holds the two
 * together). A store sets its own price per country: the app shows the store's
 * figure, never this one. Everything paid stays behind the `subscription` flag;
 * the free plan is the full product (ad-free, stats, creation).
 */
export type PaymentProviderId = 'REVENUECAT' | 'PAYMOB' | 'MANUAL';
export const PAYMENT_PROVIDER_IDS: PaymentProviderId[] = [
  'REVENUECAT',
  'PAYMOB',
];

export type CapabilityKey =
  | 'videoHd'
  | 'biggerRooms'
  | 'unlimitedAiDrafts'
  | 'creatorAnalytics'
  | 'customHostVoice'
  | 'earlyEvents'
  | 'premiumPacks';

export interface CapabilityDef {
  key: CapabilityKey;
  label: string;
  labelAr: string;
  description: string;
  descriptionAr: string;
  featureFlagKey?: string;
}

export const CAPABILITY_CATALOG: CapabilityDef[] = [
  {
    key: 'videoHd',
    label: 'HD video in rooms',
    labelAr: 'فيديو HD في الغرف',
    description: '720p instead of 360p for players.',
    descriptionAr: '720p بدلًا من 360p للاعبين.',
    featureFlagKey: 'video_rooms',
  },
  {
    key: 'biggerRooms',
    label: 'Bigger rooms',
    labelAr: 'غرف أكبر',
    description: 'No player limit instead of 8.',
    descriptionAr: 'بلا حد لعدد اللاعبين بدلًا من 8.',
  },
  {
    key: 'unlimitedAiDrafts',
    label: 'Unlimited AI drafts',
    labelAr: 'مسودات ذكاء اصطناعي بلا حدود',
    description: 'No daily cap on AI quiz drafting.',
    descriptionAr: 'بدون حد يومي لمسودات الكويزات بالذكاء الاصطناعي.',
    featureFlagKey: 'ai_drafts',
  },
  {
    key: 'creatorAnalytics',
    label: 'Creator analytics',
    labelAr: 'تحليلات المبدعين',
    description: 'Per-item stats and popular wrong answers.',
    descriptionAr: 'إحصائيات لكل سؤال والإجابات الخاطئة الشائعة.',
  },
  {
    key: 'customHostVoice',
    label: 'Custom host voice',
    labelAr: 'صوت مضيف مخصص',
    description: 'Pick the AI host voice per room.',
    descriptionAr: 'اختر صوت المضيف الذكي لكل غرفة.',
    featureFlagKey: 'ai_host',
  },
  {
    key: 'earlyEvents',
    label: 'Early event access',
    labelAr: 'وصول مبكر للفعاليات',
    description: 'Join seasonal events before everyone else.',
    descriptionAr: 'انضم إلى الفعاليات الموسمية قبل الجميع.',
  },
  {
    key: 'premiumPacks',
    label: 'Premium packs',
    labelAr: 'الباقات المميزة',
    description: 'Play the packs marked premium, alone and as a room host.',
    descriptionAr: 'العب الباقات المميزة، وحدك أو كمضيف غرفة.',
  },
];
export const CAPABILITY_KEYS: CapabilityKey[] = CAPABILITY_CATALOG.map(
  (c) => c.key,
);

/** The numeric limits a capability lifts; the number follows the capability. */
export const LIMIT_CAPABILITY = {
  maxPlayers: 'biggerRooms',
  maxVideoHeight: 'videoHd',
} as const satisfies Record<string, CapabilityKey>;

/** The stores behind RevenueCat. Each names its products its own way. */
export type StoreName = 'ios' | 'android';

export interface ProviderPriceKeys {
  monthlyEnvKey?: string;
  annualEnvKey?: string;
  /** Google Play's own ids, as `subscription:base-plan`. */
  androidMonthlyEnvKey?: string;
  androidAnnualEnvKey?: string;
  currency?: string;
  monthlyAmount?: number;
  annualAmount?: number;
}

export interface PlanConfig {
  slug: string;
  name: string;
  nameAr: string;
  description: string;
  descriptionAr: string;
  price: number;
  annualPrice?: number;
  features: string[];
  featuresAr: string[];
  limits: {
    /** Players a host on this plan may seat; `null` is no limit. */
    maxPlayers: number | null;
    aiDraftsPerDay: number;
    maxVideoHeight: number;
  } & Record<CapabilityKey, boolean>;
  providerKeys?: Partial<Record<PaymentProviderId, ProviderPriceKeys>>;
}

/** Something paid for once: a pass, or an occasion kit. */
export interface OneTimeConfig {
  slug: string;
  name: string;
  nameAr: string;
  price: number;
  providerKeys?: Partial<
    Record<
      PaymentProviderId,
      {
        oneTimeEnvKey?: string;
        androidOneTimeEnvKey?: string;
        currency?: string;
        amount?: number;
      }
    >
  >;
}

/**
 * «تذكرة القعدة»: the whole paid plan for a few days, and no renewal. The
 * host's pass opens the premium packs and sets to everyone in the room.
 */
export interface DayPassConfig extends OneTimeConfig {
  days: number;
}

/** «طقم المناسبة»: one private pack dressed for one person's day (`src/occasion`). */
export type KitConfig = OneTimeConfig;

export const PLANS: PlanConfig[] = [
  {
    slug: 'free',
    name: 'Free',
    nameAr: 'مجاني',
    description: 'Everything, ad-free.',
    descriptionAr: 'كل شيء، بدون إعلانات.',
    price: 0,
    features: [
      'All quiz formats and modes',
      'Live rooms with audio and video',
      'Create and publish quizzes',
      'Stats and leaderboards',
      'No ads, ever',
    ],
    featuresAr: [
      'كل أنواع الكويزات والأنماط',
      'غرف مباشرة بالصوت والفيديو',
      'إنشاء الكويزات ونشرها',
      'إحصائيات ولوحات صدارة',
      'بدون إعلانات، أبدًا',
    ],
    limits: {
      maxPlayers: 8,
      aiDraftsPerDay: 3,
      maxVideoHeight: 360,
      videoHd: false,
      biggerRooms: false,
      unlimitedAiDrafts: false,
      creatorAnalytics: false,
      customHostVoice: false,
      earlyEvents: false,
      premiumPacks: false,
    },
  },
  {
    slug: 'pro',
    name: 'Pro',
    nameAr: 'برو',
    description:
      'Bigger rooms, HD video, unlimited AI drafts, creator analytics, premium packs.',
    descriptionAr:
      'غرف أكبر، فيديو HD، مسودات ذكاء اصطناعي بلا حدود، تحليلات للمبدعين، والباقات المميزة.',
    price: 79,
    annualPrice: 790,
    // Only what is enforced today: a capability joins the list when it does something.
    features: [
      'Rooms with no player limit',
      'HD video',
      'Unlimited AI drafts',
      'Creator analytics',
      'Premium packs',
    ],
    featuresAr: [
      'غرف بلا حد لعدد اللاعبين',
      'فيديو HD',
      'مسودات ذكاء اصطناعي بلا حدود',
      'تحليلات المبدعين',
      'الباقات المميزة',
    ],
    limits: {
      maxPlayers: null,
      aiDraftsPerDay: 1000,
      maxVideoHeight: 720,
      videoHd: true,
      biggerRooms: true,
      unlimitedAiDrafts: true,
      creatorAnalytics: true,
      customHostVoice: true,
      earlyEvents: true,
      premiumPacks: true,
    },
    providerKeys: {
      PAYMOB: {
        monthlyEnvKey: 'PAYMOB_PRO_INTEGRATION_ID',
        currency: 'EGP',
        monthlyAmount: 7900,
        annualAmount: 79000,
      },
      REVENUECAT: {
        monthlyEnvKey: 'RC_PRO_MONTHLY_PRODUCT_ID',
        annualEnvKey: 'RC_PRO_ANNUAL_PRODUCT_ID',
        androidMonthlyEnvKey: 'RC_ANDROID_PRO_MONTHLY_PRODUCT_ID',
        androidAnnualEnvKey: 'RC_ANDROID_PRO_ANNUAL_PRODUCT_ID',
      },
    },
  },
];

export const DAY_PASSES: DayPassConfig[] = [
  {
    slug: 'pass-3d',
    name: 'Gathering pass, 3 days',
    nameAr: 'تذكرة القعدة، 3 أيام',
    price: 25,
    days: 3,
    providerKeys: {
      PAYMOB: {
        oneTimeEnvKey: 'PAYMOB_PASS_3D_INTEGRATION_ID',
        currency: 'EGP',
        amount: 2500,
      },
      REVENUECAT: {
        oneTimeEnvKey: 'RC_PASS_3D_PRODUCT_ID',
        androidOneTimeEnvKey: 'RC_ANDROID_PASS_3D_PRODUCT_ID',
      },
    },
  },
  {
    slug: 'pass-7d',
    name: 'Gathering pass, a week',
    nameAr: 'تذكرة القعدة، أسبوع',
    price: 45,
    days: 7,
    providerKeys: {
      PAYMOB: {
        oneTimeEnvKey: 'PAYMOB_PASS_7D_INTEGRATION_ID',
        currency: 'EGP',
        amount: 4500,
      },
      REVENUECAT: {
        oneTimeEnvKey: 'RC_PASS_7D_PRODUCT_ID',
        androidOneTimeEnvKey: 'RC_ANDROID_PASS_7D_PRODUCT_ID',
      },
    },
  },
  {
    slug: 'pass-14d',
    name: 'Gathering pass, two weeks',
    nameAr: 'تذكرة القعدة، أسبوعين',
    price: 79,
    days: 14,
    providerKeys: {
      PAYMOB: {
        oneTimeEnvKey: 'PAYMOB_PASS_14D_INTEGRATION_ID',
        currency: 'EGP',
        amount: 7900,
      },
      REVENUECAT: {
        oneTimeEnvKey: 'RC_PASS_14D_PRODUCT_ID',
        androidOneTimeEnvKey: 'RC_ANDROID_PASS_14D_PRODUCT_ID',
      },
    },
  },
];

export const KITS: KitConfig[] = [
  {
    slug: 'occasion-kit',
    name: 'Occasion kit',
    nameAr: 'طقم المناسبة',
    price: 99,
    // Sold by the stores only: there is no web checkout for it.
    providerKeys: {
      REVENUECAT: {
        oneTimeEnvKey: 'RC_OCCASION_KIT_PRODUCT_ID',
        androidOneTimeEnvKey: 'RC_ANDROID_OCCASION_KIT_PRODUCT_ID',
      },
    },
  },
];

export function getKitBySlug(slug: string): KitConfig | undefined {
  return KITS.find((k) => k.slug === slug);
}

export function getPlanBySlug(slug: string): PlanConfig | undefined {
  return PLANS.find((p) => p.slug === slug);
}

export function getDayPassBySlug(slug: string): DayPassConfig | undefined {
  return DAY_PASSES.find((p) => p.slug === slug);
}

/** The currency of `price`. */
export const PRICE_CURRENCY = 'EGP';

/**
 * A store's product ids of a plan, a pass or a kit, for the app to ask that
 * store about; a product that is not configured is left out.
 */
export function storeProductIds(
  item: PlanConfig | OneTimeConfig,
  env: (k: string) => string | undefined,
  store: StoreName = 'ios',
): { monthly?: string; annual?: string; oneTime?: string } {
  const keys: {
    monthlyEnvKey?: string;
    annualEnvKey?: string;
    oneTimeEnvKey?: string;
    androidMonthlyEnvKey?: string;
    androidAnnualEnvKey?: string;
    androidOneTimeEnvKey?: string;
  } = item.providerKeys?.REVENUECAT ?? {};
  const read = (k?: string) => (k ? env(k) || undefined : undefined);
  const android = store === 'android';
  const ids = {
    monthly: read(android ? keys.androidMonthlyEnvKey : keys.monthlyEnvKey),
    annual: read(android ? keys.androidAnnualEnvKey : keys.annualEnvKey),
    oneTime: read(android ? keys.androidOneTimeEnvKey : keys.oneTimeEnvKey),
  };
  return Object.fromEntries(
    Object.entries(ids).filter(([, v]) => v !== undefined),
  );
}

/** What both stores sell an item as. */
export const storesOf = (
  item: PlanConfig | OneTimeConfig,
  env: (k: string) => string | undefined,
) => ({
  ios: storeProductIds(item, env, 'ios'),
  android: storeProductIds(item, env, 'android'),
});

/** Resolve a provider product id (from env) back to a plan, a pass or a kit. */
export function getByProviderProductId(
  provider: PaymentProviderId,
  productId: string,
  env: (k: string) => string | undefined,
):
  | {
      plan?: PlanConfig;
      pass?: DayPassConfig;
      kit?: KitConfig;
      billing?: 'monthly' | 'annual';
    }
  | undefined {
  const is = (...keys: (string | undefined)[]) =>
    !!productId && keys.some((k) => k && env(k) === productId);
  for (const plan of PLANS) {
    const keys = plan.providerKeys?.[provider];
    if (is(keys?.monthlyEnvKey, keys?.androidMonthlyEnvKey))
      return { plan, billing: 'monthly' };
    if (is(keys?.annualEnvKey, keys?.androidAnnualEnvKey))
      return { plan, billing: 'annual' };
  }
  const once = (item: OneTimeConfig) => {
    const keys = item.providerKeys?.[provider];
    return is(keys?.oneTimeEnvKey, keys?.androidOneTimeEnvKey);
  };
  const pass = DAY_PASSES.find(once);
  if (pass) return { pass };
  const kit = KITS.find(once);
  return kit ? { kit } : undefined;
}
