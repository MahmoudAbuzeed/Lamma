import { makeConfig, makeFlags } from '../../../test/kit/mocks';
import { PaymentProviderRegistry } from './payment-provider.registry';
import { PaymobProvider } from './paymob.provider';
import { RevenueCatProvider } from './revenuecat.provider';

const build = (flags: Record<string, boolean>) => {
  const f = makeFlags(flags);
  const config = makeConfig() as any;
  return {
    flags: f,
    registry: new PaymentProviderRegistry(
      f as any,
      new RevenueCatProvider(config),
      new PaymobProvider(config),
    ),
  };
};

describe('PaymentProviderRegistry', () => {
  it('returns providers by id and rejects unknown ids', () => {
    const { registry } = build({});
    expect(registry.get('PAYMOB')).toBeInstanceOf(PaymobProvider);
    expect(registry.get('REVENUECAT')).toBeInstanceOf(RevenueCatProvider);
    expect(() => registry.get('MANUAL')).toThrow(
      expect.objectContaining({
        status: 400,
        response: expect.objectContaining({
          code: 'PAYMENT_PROVIDER_UNKNOWN',
          params: { id: 'MANUAL' },
        }),
      }),
    );
  });

  it.each([
    [{}, false, false],
    [{ payment_paymob: true, payment_revenuecat: true }, false, false],
    [{ subscription: true }, false, false],
    [{ subscription: true, payment_paymob: true }, true, false],
    [{ subscription: true, payment_revenuecat: true }, false, true],
    [
      { subscription: false, payment_paymob: true, payment_revenuecat: true },
      false,
      false,
    ],
  ])('flags %o → paymob %p, revenuecat %p', (flags, paymob, rc) => {
    const { registry } = build(flags);
    expect(registry.isProviderEnabled('PAYMOB')).toBe(paymob);
    expect(registry.isProviderEnabled('REVENUECAT')).toBe(rc);
    expect(registry.isProviderEnabled('MANUAL')).toBe(false);
  });

  it('is fail-closed: a missing flag counts as off', () => {
    const { registry, flags } = build({});
    registry.isProviderEnabled('PAYMOB');
    expect(flags.isExplicitlyEnabled).toHaveBeenCalledWith('subscription');
    expect(flags.isEnabled).not.toHaveBeenCalled();
    expect(registry.enabledProviders()).toEqual([]);
  });

  it('lists enabled providers in a stable order with auto-renew support', () => {
    const { registry } = build({
      subscription: true,
      payment_paymob: true,
      payment_revenuecat: true,
    });
    expect(registry.enabledProviders()).toEqual([
      { id: 'REVENUECAT', supportsAutoRenew: true },
      { id: 'PAYMOB', supportsAutoRenew: false },
    ]);
  });

  it('lists nothing while the master flag is off', () => {
    const { registry } = build({ payment_paymob: true });
    expect(registry.enabledProviders()).toEqual([]);
  });

  describe('providersFor', () => {
    it('gives an account on the preview the store purchase while every flag is off', () => {
      const { registry } = build({});
      expect(registry.providersFor(false)).toEqual([]);
      expect(registry.providersFor(true)).toEqual([
        { id: 'REVENUECAT', supportsAutoRenew: true },
      ]);
    });

    it('never opens the hosted checkout through the preview', () => {
      const { registry } = build({ payment_paymob: true });
      expect(registry.providersFor(true).map((p) => p.id)).toEqual([
        'REVENUECAT',
      ]);
      expect(registry.isProviderEnabled('PAYMOB')).toBe(false);
    });

    it('adds nothing once the flags offer the store to everyone', () => {
      const { registry } = build({
        subscription: true,
        payment_revenuecat: true,
        payment_paymob: true,
      });
      expect(registry.providersFor(true)).toEqual(registry.enabledProviders());
      expect(registry.providersFor(false)).toEqual(registry.enabledProviders());
    });

    it('lists the store first beside a web checkout that is on', () => {
      const { registry } = build({ subscription: true, payment_paymob: true });
      expect(registry.providersFor(true).map((p) => p.id)).toEqual([
        'REVENUECAT',
        'PAYMOB',
      ]);
    });
  });
});
