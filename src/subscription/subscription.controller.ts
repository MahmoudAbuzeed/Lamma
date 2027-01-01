import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiExcludeEndpoint,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { SKIP_ALL_THROTTLERS } from '../common/throttlers';
import type { Request } from 'express';
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { SubscriptionService } from './subscription.service';
import { PaymentProviderRegistry } from './providers/payment-provider.registry';
import { EntitlementService } from './entitlement.service';
import {
  CAPABILITY_KEYS,
  PAYMENT_PROVIDER_IDS,
  getPlanBySlug,
} from './plans.config';
import type { CapabilityKey, PaymentProviderId } from './plans.config';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../common/guards/optional-jwt-auth.guard';
import { AdminGuard } from '../common/guards/admin.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { coded, ReqLocale } from '../i18n';
import {
  PaymentEventsQuery,
  PaymentsPreviewDto,
  SetCapabilityDto,
} from './dto/subscription.dto';
import type { Locale } from '../i18n';

class CheckoutDto {
  @IsIn(['REVENUECAT', 'PAYMOB']) provider: PaymentProviderId;
  @IsOptional() @IsString() planSlug?: string;
  @IsOptional() @IsIn(['monthly', 'annual']) billing?: 'monthly' | 'annual';
  @IsOptional() @IsString() passSlug?: string;
}

class GrantDaysDto {
  @IsInt() @Min(1) @Max(365) days: number;
  @IsOptional() @IsString() reason?: string;
}

@ApiTags('subscription')
@Controller('subscription')
export class SubscriptionController {
  private readonly logger = new Logger(SubscriptionController.name);

  constructor(
    private readonly subscriptions: SubscriptionService,
    private readonly registry: PaymentProviderRegistry,
  ) {}

  @ApiBearerAuth('bearer')
  @UseGuards(OptionalJwtAuthGuard)
  @Get('plans')
  plans(@ReqLocale() locale: Locale) {
    return this.subscriptions.plans(locale);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Get('me')
  @ApiOperation({
    summary:
      'My plan, capabilities and subscription (free for everyone while payments are off)',
  })
  me(@CurrentUser('id') userId: string) {
    return this.subscriptions.me(userId);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Post('checkout')
  @ApiOperation({
    summary:
      'Create a checkout (Paymob) or explain the in-app purchase path; 403 while payments are off',
  })
  checkout(@CurrentUser('id') userId: string, @Body() dto: CheckoutDto) {
    if (dto.passSlug)
      return this.subscriptions.checkoutDayPass(
        userId,
        dto.provider,
        dto.passSlug,
      );
    if (!dto.planSlug)
      throw new BadRequestException(coded('CHECKOUT_TARGET_REQUIRED'));
    return this.subscriptions.checkout(
      userId,
      dto.provider,
      dto.planSlug,
      dto.billing ?? 'monthly',
    );
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Post('cancel')
  cancel(@CurrentUser('id') userId: string) {
    return this.subscriptions.cancel(userId);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Throttle({ medium: { limit: 6, ttl: 60_000 } })
  @Post('sync')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Read my subscription from the store and answer as subscription/me: after a purchase, and for "Restore purchases"',
  })
  sync(@CurrentUser('id') userId: string) {
    return this.subscriptions.sync(userId);
  }

  // Webhooks are never flag-gated: in-flight payments must settle even if a
  // provider was just turned off in the admin console.
  @ApiExcludeEndpoint()
  @SkipThrottle(SKIP_ALL_THROTTLERS)
  @Post('webhook/:provider')
  @HttpCode(HttpStatus.OK)
  async webhook(
    @Param('provider') providerParam: string,
    @Req() req: Request & { rawBody?: Buffer },
    @Body() body: Record<string, unknown>,
    @Query('hmac') hmac?: string,
  ) {
    const map: Record<string, PaymentProviderId> = {
      revenuecat: 'REVENUECAT',
      apple: 'REVENUECAT',
      google: 'REVENUECAT',
      paymob: 'PAYMOB',
    };
    const id = map[providerParam.toLowerCase()];
    if (!id || !PAYMENT_PROVIDER_IDS.includes(id))
      throw new BadRequestException(
        coded('WEBHOOK_PROVIDER_UNKNOWN', { provider: providerParam }),
      );
    if (!body || Object.keys(body).length === 0)
      throw new BadRequestException(coded('WEBHOOK_EMPTY'));
    const provider = this.registry.get(id);
    const headers = { ...(req.headers as Record<string, string | undefined>) };
    if (id === 'PAYMOB' && hmac) headers['x-paymob-hmac'] = hmac;
    if (
      !provider.verifyWebhookSignature(
        req.rawBody ?? JSON.stringify(body),
        headers,
        body,
      )
    ) {
      this.logger.error(`${id} webhook rejected: invalid signature`);
      throw new BadRequestException(coded('WEBHOOK_SIGNATURE_INVALID'));
    }
    const event = provider.parseWebhookEvent(body, headers);
    const outcome = await this.subscriptions.handleProviderWebhook(event);
    return { received: true, type: event.type, outcome };
  }
}

@ApiTags('admin')
@ApiBearerAuth('bearer')
@UseGuards(AdminGuard)
@Controller('admin/billing')
export class AdminBillingController {
  constructor(
    private readonly subscriptions: SubscriptionService,
    private readonly entitlements: EntitlementService,
  ) {}

  @Post('users/:id/grant-days')
  @ApiOperation({
    summary: 'Grant Pro days (manual, referral rewards, support)',
  })
  grant(
    @CurrentUser('id') adminId: string,
    @Param('id') userId: string,
    @Body() dto: GrantDaysDto,
  ) {
    return this.subscriptions.adminGrantDays(
      adminId,
      userId,
      dto.days,
      dto.reason,
    );
  }

  @Post('users/:id/grant-kit')
  @ApiOperation({ summary: 'Give one occasion kit (support, trying it out)' })
  grantKit(@CurrentUser('id') adminId: string, @Param('id') userId: string) {
    return this.subscriptions.adminGrantKit(adminId, userId);
  }

  @Put('users/:id/preview')
  @ApiOperation({
    summary:
      'Let one account buy through the store while payments are off for everyone else (testers, the store review account)',
  })
  preview(
    @CurrentUser('id') adminId: string,
    @Param('id') userId: string,
    @Body() dto: PaymentsPreviewDto,
  ) {
    return this.subscriptions.setPaymentsPreview(adminId, userId, dto.enabled);
  }

  @Get('events')
  @ApiOperation({
    summary:
      'Payment events as they arrived and what was done with each, newest first; ?userId narrows to one user',
  })
  events(@Query() q: PaymentEventsQuery) {
    return this.subscriptions.paymentEvents(q);
  }

  @Get('capabilities')
  matrix() {
    return this.entitlements.matrix();
  }

  @Put('capabilities/:planSlug/:key')
  setCapability(
    @Param('planSlug') planSlug: string,
    @Param('key') key: string,
    @Body() dto: SetCapabilityDto,
  ) {
    if (!CAPABILITY_KEYS.includes(key as CapabilityKey))
      throw new BadRequestException(coded('CAPABILITY_UNKNOWN'));
    if (!getPlanBySlug(planSlug))
      throw new NotFoundException(coded('PLAN_NOT_FOUND'));
    return this.entitlements.setCapability(
      planSlug,
      key as CapabilityKey,
      dto.enabled,
    );
  }
}
