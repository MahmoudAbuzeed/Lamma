import { readFileSync } from 'fs';
import { resolve } from 'path';
import { FEATURE_FLAGS } from '../../prisma/seed-feature-flags';
import {
  CAPABILITY_CATALOG,
  CAPABILITY_KEYS,
  DAY_PASSES,
  PAYMENT_PROVIDER_IDS,
  PLANS,
  PRICE_CURRENCY,
  getByProviderProductId,
  getDayPassBySlug,
  getPlanBySlug,
  storeProductIds,
} from './plans.config';

const ARABIC = /[؀-ۿ]/;

describe('plans config', () => {
  it('has unique capability keys with both languages filled', () => {
    expect(new Set(CAPABILITY_KEYS).size).toBe(CAPABILITY_CATALOG.length);
    for (const c of CAPABILITY_CATALOG) {
      expect(c.label).not.toMatch(ARABIC);
      expect(c.labelAr).toMatch(ARABIC);
      expect(c.description.length).toBeGreaterThan(0);
      expect(c.descriptionAr).toMatch(ARABIC);
    }
  });

  it('points capability flags at seeded feature flags', () => {
    const seeded = new Set(FEATURE_FLAGS.map((f) => f.key));
    for (const c of CAPABILITY_CATALOG)
      if (c.featureFlagKey) expect(seeded).toContain(c.featureFlagKey);
  });

  it.each(PLANS.map((p) => [p.slug, p] as const))(
    '%s sets every capability and matching feature lists',
    (_slug, plan) => {
      for (const k of CAPABILITY_KEYS)
        expect(typeof plan.limits[k]).toBe('boolean');
      expect(plan.features.length).toBe(plan.featuresAr.length);
      for (const f of plan.featuresAr) expect(f).toMatch(ARABIC);
      expect(plan.nameAr).toMatch(ARABIC);
      expect(plan.limits.maxPlayers ?? Infinity).toBeGreaterThan(0);
      expect(plan.limits.maxVideoHeight).toBeGreaterThan(0);
    },
  );

  it('keeps the free plan free with no paid capability', () => {
    const free = getPlanBySlug('free')!;
    expect(free.price).toBe(0);
    expect(free.providerKeys).toBeUndefined();
    for (const k of CAPABILITY_KEYS) expect(free.limits[k]).toBe(false);
  });

  it('gives pro every capability and strictly better limits', () => {
    const free = getPlanBySlug('free')!;
    const pro = getPlanBySlug('pro')!;
    for (const k of CAPABILITY_KEYS) expect(pro.limits[k]).toBe(true);
    expect(free.limits.maxPlayers).toBe(8);
    expect(pro.limits.maxPlayers).toBeNull();
    expect(pro.limits.aiDraftsPerDay).toBeGreaterThan(
      free.limits.aiDraftsPerDay,
    );
    expect(pro.limits.maxVideoHeight).toBeGreaterThan(
      free.limits.maxVideoHeight,
    );
    expect(pro.annualPrice).toBeLessThan(pro.price * 12);
  });

  it('has one price table: Paymob charges, in piasters, exactly the EGP price', () => {
    expect(PRICE_CURRENCY).toBe('EGP');
    const pro = getPlanBySlug('pro')!;
    const paymob = pro.providerKeys!.PAYMOB!;
    expect(paymob.currency).toBe(PRICE_CURRENCY);
    expect(paymob.monthlyAmount).toBe(pro.price * 100);
    expect(paymob.annualAmount).toBe(pro.annualPrice! * 100);
    for (const pass of DAY_PASSES) {
      const keys = pass.providerKeys!.PAYMOB!;
      expect(keys.currency).toBe(PRICE_CURRENCY);
      expect(keys.amount).toBe(pass.price * 100);
    }
  });

  it('promises in Pro only what a capability enforces today', () => {
    const pro = getPlanBySlug('pro')!;
    const text = [...pro.features, ...pro.featuresAr].join(' | ');
    expect(pro.features).toHaveLength(4);
    expect(text).not.toMatch(/host voice|event/i);
    expect(text).not.toMatch(/صوت مضيف|الفعاليات/);
  });

  it('names the store products a plan or pass is sold as, leaving out what is not configured', () => {
    const env = (k: string) =>
      ({
        RC_PRO_MONTHLY_PRODUCT_ID: 'pro_monthly',
        RC_PRO_ANNUAL_PRODUCT_ID: '',
        RC_PASS_3D_PRODUCT_ID: 'pass_3d',
      })[k];
    expect(storeProductIds(getPlanBySlug('pro')!, env)).toEqual({
      monthly: 'pro_monthly',
    });
    expect(storeProductIds(getDayPassBySlug('pass-3d')!, env)).toEqual({
      oneTime: 'pass_3d',
    });
    expect(storeProductIds(getDayPassBySlug('pass-7d')!, env)).toEqual({});
    expect(storeProductIds(getPlanBySlug('free')!, env)).toEqual({});
  });

  it('has unique slugs, positive durations and prices rising with days', () => {
    const slugs = [...PLANS, ...DAY_PASSES].map((p) => p.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    const sorted = [...DAY_PASSES].sort((a, b) => a.days - b.days);
    sorted.forEach((p, i) => {
      expect(p.days).toBeGreaterThan(0);
      expect(p.nameAr).toMatch(ARABIC);
      if (i > 0) expect(p.price).toBeGreaterThan(sorted[i - 1].price);
    });
  });

  it('declares every provider env key in .env.example', () => {
    const example = readFileSync(
      resolve(__dirname, '../../.env.example'),
      'utf8',
    );
    const keys = [
      ...PLANS.flatMap((p) =>
        Object.values(p.providerKeys ?? {}).flatMap((k) => [
          k.monthlyEnvKey,
          k.annualEnvKey,
        ]),
      ),
      ...DAY_PASSES.flatMap((p) =>
        Object.values(p.providerKeys ?? {}).map((k) => k.oneTimeEnvKey),
      ),
    ].filter((k): k is string => !!k);
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) expect(example).toMatch(new RegExp(`^${k}=`, 'm'));
  });

  it('lists only the real checkout providers', () => {
    expect(PAYMENT_PROVIDER_IDS).toEqual(['REVENUECAT', 'PAYMOB']);
  });
});

describe('lookups', () => {
  it('finds plans and passes by slug', () => {
    expect(getPlanBySlug('pro')?.name).toBe('Pro');
    expect(getPlanBySlug('nope')).toBeUndefined();
    expect(getDayPassBySlug('pass-7d')?.days).toBe(7);
    expect(getDayPassBySlug('pro')).toBeUndefined();
  });

  describe('getByProviderProductId', () => {
    const env: Record<string, string> = {
      RC_PRO_MONTHLY_PRODUCT_ID: 'rc_pro_m',
      RC_PRO_ANNUAL_PRODUCT_ID: 'rc_pro_y',
      RC_PASS_3D_PRODUCT_ID: 'rc_3d',
      RC_PASS_14D_PRODUCT_ID: 'rc_14d',
      PAYMOB_PRO_INTEGRATION_ID: '111',
      PAYMOB_PASS_7D_INTEGRATION_ID: '222',
    };
    const get = (k: string) => env[k];

    it('resolves monthly and annual plan products', () => {
      expect(getByProviderProductId('REVENUECAT', 'rc_pro_m', get)).toEqual({
        plan: getPlanBySlug('pro'),
        billing: 'monthly',
      });
      expect(getByProviderProductId('REVENUECAT', 'rc_pro_y', get)).toEqual({
        plan: getPlanBySlug('pro'),
        billing: 'annual',
      });
      expect(getByProviderProductId('PAYMOB', '111', get)).toEqual({
        plan: getPlanBySlug('pro'),
        billing: 'monthly',
      });
    });

    it('resolves day passes', () => {
      expect(getByProviderProductId('REVENUECAT', 'rc_3d', get)).toEqual({
        pass: getDayPassBySlug('pass-3d'),
      });
      expect(getByProviderProductId('REVENUECAT', 'rc_14d', get)).toEqual({
        pass: getDayPassBySlug('pass-14d'),
      });
      expect(getByProviderProductId('PAYMOB', '222', get)).toEqual({
        pass: getDayPassBySlug('pass-7d'),
      });
    });

    it('does not cross providers or match unset env keys', () => {
      expect(getByProviderProductId('PAYMOB', 'rc_pro_m', get)).toBeUndefined();
      expect(getByProviderProductId('REVENUECAT', '111', get)).toBeUndefined();
      expect(getByProviderProductId('MANUAL', 'rc_pro_m', get)).toBeUndefined();
      expect(
        getByProviderProductId('REVENUECAT', 'rc_7d', () => undefined),
      ).toBeUndefined();
    });
  });
});
