import { BadRequestException, Injectable } from '@nestjs/common';
import { FeatureFlagService } from '../../feature-flag/feature-flag.service';
import { PaymentProvider } from './payment-provider.interface';
import { PAYMENT_PROVIDER_IDS, PaymentProviderId } from '../plans.config';
import { RevenueCatProvider } from './revenuecat.provider';
import { PaymobProvider } from './paymob.provider';
import { coded } from '../../i18n';

const MASTER_FLAG = 'subscription';

@Injectable()
export class PaymentProviderRegistry {
  private readonly byId: Partial<Record<PaymentProviderId, PaymentProvider>>;

  constructor(
    private readonly flags: FeatureFlagService,
    revenueCat: RevenueCatProvider,
    paymob: PaymobProvider,
  ) {
    this.byId = { REVENUECAT: revenueCat, PAYMOB: paymob };
  }

  get(id: PaymentProviderId): PaymentProvider {
    const p = this.byId[id];
    if (!p)
      throw new BadRequestException(coded('PAYMENT_PROVIDER_UNKNOWN', { id }));
    return p;
  }

  /** Fail-closed: both the master flag and the provider flag must be explicitly on. */
  isProviderEnabled(id: PaymentProviderId): boolean {
    if (!this.flags.isExplicitlyEnabled(MASTER_FLAG)) return false;
    const p = this.byId[id];
    return !!p && this.flags.isExplicitlyEnabled(p.featureFlagKey);
  }

  enabledProviders() {
    if (!this.flags.isExplicitlyEnabled(MASTER_FLAG)) return [];
    return PAYMENT_PROVIDER_IDS.filter((id) => this.isProviderEnabled(id)).map(
      (id) => ({ id, supportsAutoRenew: this.byId[id]!.supportsAutoRenew }),
    );
  }
}
