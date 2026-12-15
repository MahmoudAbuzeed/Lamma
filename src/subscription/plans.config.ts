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

export interface ProviderPriceKeys {
  monthlyEnvKey?: string;
  annualEnvKey?: string;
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

export interface DayPassConfig {
  slug: string;
  name: string;
  nameAr: string;
  price: number;
  days: number;
  providerKeys?: Partial<
    Record<
      PaymentProviderId,
      { oneTimeEnvKey?: string; currency?: string; amount?: number }
    >
  >;
}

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
      },
    },
  },
];

export const DAY_PASSES: DayPassConfig[] = [
  {
    slug: 'pass-3d',
    name: '3-day pass',
    nameAr: 'تذكرة 3 أيام',
    price: 25,
    days: 3,
    providerKeys: {
      PAYMOB: {
        oneTimeEnvKey: 'PAYMOB_PASS_3D_INTEGRATION_ID',
        currency: 'EGP',
        amount: 2500,
      },
      REVENUECAT: { oneTimeEnvKey: 'RC_PASS_3D_PRODUCT_ID' },
    },
  },
  {
    slug: 'pass-7d',
    name: '7-day pass',
    nameAr: 'تذكرة أسبوع',
    price: 45,
    days: 7,
    providerKeys: {
      PAYMOB: {
        oneTimeEnvKey: 'PAYMOB_PASS_7D_INTEGRATION_ID',
        currency: 'EGP',
        amount: 4500,
      },
      REVENUECAT: { oneTimeEnvKey: 'RC_PASS_7D_PRODUCT_ID' },
    },
  },
  {
    slug: 'pass-14d',
    name: '14-day pass',
    nameAr: 'تذكرة أسبوعين',
    price: 79,
    days: 14,
    providerKeys: {
      PAYMOB: {
        oneTimeEnvKey: 'PAYMOB_PASS_14D_INTEGRATION_ID',
        currency: 'EGP',
        amount: 7900,
      },
      REVENUECAT: { oneTimeEnvKey: 'RC_PASS_14D_PRODUCT_ID' },
    },
  },
];

export function getPlanBySlug(slug: string): PlanConfig | undefined {
  return PLANS.find((p) => p.slug === slug);
}

export function getDayPassBySlug(slug: string): DayPassConfig | undefined {
  return DAY_PASSES.find((p) => p.slug === slug);
}

/** The currency of `price`. */
export const PRICE_CURRENCY = 'EGP';

/**
 * The App Store product ids of a plan or pass, for the app to ask the store
 * about; a product that is not configured is left out.
 */
export function storeProductIds(
  item: PlanConfig | DayPassConfig,
  env: (k: string) => string | undefined,
): { monthly?: string; annual?: string; oneTime?: string } {
  const keys: {
    monthlyEnvKey?: string;
    annualEnvKey?: string;
    oneTimeEnvKey?: string;
  } = item.providerKeys?.REVENUECAT ?? {};
  const read = (k?: string) => (k ? env(k) || undefined : undefined);
  const ids = {
    monthly: read(keys.monthlyEnvKey),
    annual: read(keys.annualEnvKey),
    oneTime: read(keys.oneTimeEnvKey),
  };
  return Object.fromEntries(
    Object.entries(ids).filter(([, v]) => v !== undefined),
  );
}

/** Resolve a provider product id (from env) back to a plan or pass. */
export function getByProviderProductId(
  provider: PaymentProviderId,
  productId: string,
  env: (k: string) => string | undefined,
):
  | { plan?: PlanConfig; pass?: DayPassConfig; billing?: 'monthly' | 'annual' }
  | undefined {
  for (const plan of PLANS) {
    const keys = plan.providerKeys?.[provider];
    if (keys?.monthlyEnvKey && env(keys.monthlyEnvKey) === productId)
      return { plan, billing: 'monthly' };
    if (keys?.annualEnvKey && env(keys.annualEnvKey) === productId)
      return { plan, billing: 'annual' };
  }
  for (const pass of DAY_PASSES) {
    const keys = pass.providerKeys?.[provider];
    if (keys?.oneTimeEnvKey && env(keys.oneTimeEnvKey) === productId)
      return { pass };
  }
  return undefined;
}
