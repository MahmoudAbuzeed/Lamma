import { Global, Module } from '@nestjs/common';
import { SubscriptionService } from './subscription.service';
import {
  AdminBillingController,
  SubscriptionController,
} from './subscription.controller';
import { EntitlementService } from './entitlement.service';
import { PaymentProviderRegistry } from './providers/payment-provider.registry';
import { RevenueCatProvider } from './providers/revenuecat.provider';
import { RevenueCatClient } from './providers/revenuecat.client';
import { PaymobProvider } from './providers/paymob.provider';

@Global()
@Module({
  controllers: [SubscriptionController, AdminBillingController],
  providers: [
    SubscriptionService,
    EntitlementService,
    PaymentProviderRegistry,
    RevenueCatProvider,
    RevenueCatClient,
    PaymobProvider,
  ],
  exports: [SubscriptionService, EntitlementService],
})
export class SubscriptionModule {}
