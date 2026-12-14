import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import { PowService } from '../common/captcha/pow.service';
import { TurnstileService } from '../common/captcha/turnstile.service';
import { recordServerEvent } from '../analytics/server-events';
import {
  dialCountries,
  maskPhone,
  parseMobile,
  phoneCountries,
  type DialCountry,
  type MobileNumber,
} from '../common/utils/phone';
import {
  PHONE_AUTH_FLAG,
  PhoneCodeService,
} from '../phone-code/phone-code.service';
import { PhoneCodeDeliveryError } from '../phone-code/transports/phone-code-transport';
import { coded, t, toLocale, type Locale } from '../i18n';
import { AuthService, type RequestContext } from './auth.service';
import { PhoneStartDto, PhoneVerifyDto } from './dto/phone.dto';
import { OTP_TTL_MS, PHONE_CODE_COOLDOWN_SECONDS, sixDigits } from './otp';
import { PhoneCodeStore } from './phone-code.store';

/**
 * Sign-in with a phone number: `start` sends a code, `verify` proves the
 * number with it and hands over to `AuthService.phoneLogin`, which owns the
 * account. A new number and a known one go through the same two calls.
 */
@Injectable()
export class PhoneAuthService {
  private readonly logger = new Logger(PhoneAuthService.name);
  private readonly countries: string[];
  private readonly countryLists = new Map<Locale, DialCountry[]>();

  constructor(
    private readonly auth: AuthService,
    private readonly store: PhoneCodeStore,
    private readonly codes: PhoneCodeService,
    private readonly flags: FeatureFlagService,
    private readonly pow: PowService,
    private readonly turnstile: TurnstileService,
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    const countries = phoneCountries(
      config.get<string>('PHONE_AUTH_COUNTRIES'),
    );
    this.countries = countries.length ? countries : ['EG'];
  }

  private assertOn(): void {
    if (!this.flags.isExplicitlyEnabled(PHONE_AUTH_FLAG)) {
      throw new ForbiddenException(coded('PHONE_AUTH_OFF'));
    }
  }

  /** The countries a number may be from, for the app's picker. */
  countryList(locale: Locale) {
    this.assertOn();
    let countries = this.countryLists.get(locale);
    if (!countries) {
      countries = dialCountries(this.countries, locale);
      this.countryLists.set(locale, countries);
    }
    return {
      defaultCountry: this.countries[0],
      channel: this.codes.channel,
      countries,
    };
  }

  private allowedNumber(input: string, country?: string): MobileNumber {
    const number = parseMobile(input, country ?? this.countries[0]);
    if (!number) throw new BadRequestException(coded('PHONE_INVALID'));
    if (!this.countries.includes(number.country)) {
      throw new BadRequestException(
        coded('PHONE_COUNTRY_UNSUPPORTED', {
          countries: this.countries.join(','),
        }),
      );
    }
    return number;
  }

  async start(dto: PhoneStartDto, ctx: RequestContext = {}) {
    this.assertOn();
    if (!this.codes.canSend()) {
      throw new ServiceUnavailableException(coded('PHONE_AUTH_UNAVAILABLE'));
    }
    const number = this.allowedNumber(dto.phone, dto.country);

    if (!this.pow.verify(dto.powSolution)) {
      throw new BadRequestException(coded('POW_FAILED'));
    }
    // Each code is paid for, so a solved challenge buys one request, not as
    // many as fit in the two minutes it lives.
    const challenge = this.pow.challengeId(dto.powSolution);
    if (challenge && !(await this.store.claimPow(challenge))) {
      throw new BadRequestException(coded('POW_FAILED'));
    }
    if (!(await this.turnstile.verify(dto.turnstileToken, ctx.ip))) {
      throw new BadRequestException(coded('CAPTCHA_FAILED'));
    }

    const locked = await this.store.lockedForSeconds(number.e164);
    if (locked > 0) {
      throw new ForbiddenException(
        coded('OTP_LOCKED', { mins: Math.ceil(locked / 60) }),
      );
    }

    const reserved = await this.store.reserve(number.e164, ctx.ip);
    if (!reserved.ok) {
      if (reserved.reason === 'cooldown') {
        throw new HttpException(
          // The number lets the app open the code screen: the code that was
          // sent still works. Not in the message, so it never reaches a log.
          coded('PHONE_CODE_COOLDOWN', {
            seconds: reserved.seconds,
            phone: number.e164,
            channel: this.codes.channel,
          }),
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      if (reserved.reason === 'global') {
        this.logger.error(
          "Phone codes stopped: the day's ceiling (PHONE_CODE_DAILY_GLOBAL_LIMIT) is reached",
        );
        throw new ServiceUnavailableException(coded('PHONE_AUTH_UNAVAILABLE'));
      }
      throw new HttpException(
        coded('PHONE_CODE_LIMIT'),
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const code = sixDigits();
    const locale = toLocale(dto.locale ?? ctx.locale);
    await this.store.put(number.e164, code);
    try {
      const outcome = await this.codes.send({ to: number.e164, code, locale });
      if (outcome === 'sent') {
        recordServerEvent(this.prisma, 'phone_code_sent', null, {
          channel: this.codes.channel,
          country: number.country,
        });
      }
    } catch (err) {
      const kind =
        err instanceof PhoneCodeDeliveryError ? err.kind : 'provider';
      // A request that got no answer may still be delivered, and is charged
      // if it is: its code stays valid and its place in the budgets is kept.
      if (kind !== 'timeout') await this.store.release(number.e164, ctx.ip);
      this.logger.error(
        `Code for ${maskPhone(number.e164)} not sent (${kind}): ${err instanceof Error ? err.message : String(err)}`,
      );
      if (kind === 'recipient') {
        throw new BadRequestException(
          coded('PHONE_UNREACHABLE', { channel: this.codes.channel }),
        );
      }
      throw new ServiceUnavailableException(coded('PHONE_AUTH_UNAVAILABLE'));
    }

    return {
      message: t(locale, `auth.phone_code_sent_${this.codes.channel}`),
      phone: number.e164,
      channel: this.codes.channel,
      expiresInSeconds: OTP_TTL_MS / 1000,
      resendInSeconds: PHONE_CODE_COOLDOWN_SECONDS,
    };
  }

  async verify(
    dto: PhoneVerifyDto,
    ctx: RequestContext = {},
    guestUserId?: string,
  ) {
    this.assertOn();
    const number = parseMobile(dto.phone);
    if (!number) throw new BadRequestException(coded('PHONE_INVALID'));

    const check = await this.store.check(number.e164, dto.otp);
    if (check.result === 'locked') {
      throw new ForbiddenException(
        coded('OTP_LOCKED', { mins: Math.ceil(check.seconds / 60) }),
      );
    }
    if (check.result !== 'ok') {
      throw new BadRequestException(coded('OTP_INVALID'));
    }

    // Whether the number has an account, is banned, or would be one sign-up
    // too many for this address is only said from here on: to someone who
    // holds the number.
    return this.auth.phoneLogin(
      {
        phone: number.e164,
        country: number.country,
        name: dto.name,
        signupSource: dto.signupSource,
      },
      ctx,
      guestUserId,
    );
  }
}
