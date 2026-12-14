import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { maskPhone } from '../common/utils/phone';
import {
  PHONE_CODE_CHANNELS,
  PhoneCodeDeliveryError,
  type OutgoingPhoneCode,
  type PhoneCodeChannel,
  type PhoneCodeTransport,
} from './transports/phone-code-transport';
import { TwilioSmsTransport } from './transports/twilio-sms.transport';
import { WhatsAppCloudTransport } from './transports/whatsapp-cloud.transport';

/** Fail-closed: every code is paid for, so a missing row means off. */
export const PHONE_AUTH_FLAG = 'phone_auth';

/** The channel a dry run names when `PHONE_CODE_CHANNEL` picks none. */
const DEFAULT_CHANNEL: PhoneCodeChannel = 'sms';

const WHATSAPP_KEYS = [
  'WHATSAPP_ACCESS_TOKEN',
  'WHATSAPP_PHONE_NUMBER_ID',
  'WHATSAPP_OTP_TEMPLATE',
] as const;
const TWILIO_KEYS = [
  'TWILIO_ACCOUNT_SID',
  'TWILIO_AUTH_TOKEN',
  'TWILIO_SMS_FROM',
] as const;

/**
 * The values of a provider's keys when all are set, else null, with a warning
 * when only some are: a half-filled provider is a mistake, an empty one is not.
 */
function settings<K extends string>(
  config: ConfigService,
  logger: Logger,
  label: string,
  keys: readonly K[],
): Record<K, string> | null {
  const values = {} as Record<K, string>;
  const missing: K[] = [];
  for (const key of keys) {
    const value = config.get<string>(key);
    if (value) values[key] = value;
    else missing.push(key);
  }
  if (!missing.length) return values;
  if (missing.length < keys.length) {
    logger.warn(`${label} codes are off: ${missing.join(', ')} not set`);
  }
  return null;
}

function whatsapp(config: ConfigService, logger: Logger) {
  const set = settings(config, logger, 'WhatsApp', WHATSAPP_KEYS);
  return (
    set &&
    new WhatsAppCloudTransport({
      accessToken: set.WHATSAPP_ACCESS_TOKEN,
      phoneNumberId: set.WHATSAPP_PHONE_NUMBER_ID,
      template: set.WHATSAPP_OTP_TEMPLATE,
      languages: {
        ar: config.get<string>('WHATSAPP_OTP_LANG_AR') || 'ar',
        en: config.get<string>('WHATSAPP_OTP_LANG_EN') || 'en',
      },
      graphVersion: config.get<string>('WHATSAPP_GRAPH_VERSION') || 'v26.0',
    })
  );
}

function sms(config: ConfigService, logger: Logger) {
  const set = settings(config, logger, 'SMS', TWILIO_KEYS);
  return (
    set &&
    new TwilioSmsTransport({
      accountSid: set.TWILIO_ACCOUNT_SID,
      authToken: set.TWILIO_AUTH_TOKEN,
      from: set.TWILIO_SMS_FROM,
    })
  );
}

const PROVIDERS: Record<
  PhoneCodeChannel,
  (config: ConfigService, logger: Logger) => PhoneCodeTransport | null
> = { sms, whatsapp };

/** `PHONE_CODE_CHANNEL` when it names a channel, else undefined. */
function pinnedChannel(config: ConfigService): PhoneCodeChannel | undefined {
  const value = config.get<string>('PHONE_CODE_CHANNEL');
  return PHONE_CODE_CHANNELS.find((channel) => channel === value);
}

/**
 * The one channel `PHONE_CODE_CHANNEL` names, when its provider is set up.
 * With no channel named: WhatsApp when it is set up, since a code costs about
 * a hundredth there of what a text does, else SMS.
 */
function pickTransport(
  config: ConfigService,
  logger: Logger,
): PhoneCodeTransport | null {
  const pinned = pinnedChannel(config);
  if (pinned) return PROVIDERS[pinned](config, logger);
  return whatsapp(config, logger) ?? sms(config, logger);
}

/** Sends a sign-in code to a phone number over whichever provider is set up. */
@Injectable()
export class PhoneCodeService {
  private readonly logger = new Logger(PhoneCodeService.name);
  private readonly transport: PhoneCodeTransport | null;
  private readonly production: boolean;
  private readonly dryRunChannel: PhoneCodeChannel;

  constructor(config: ConfigService) {
    this.production = config.get<string>('NODE_ENV') === 'production';
    this.transport = pickTransport(config, this.logger);
    this.dryRunChannel = pinnedChannel(config) ?? DEFAULT_CHANNEL;
    if (this.transport) {
      this.logger.log(`Phone codes go out via ${this.transport.name}`);
    } else if (this.production) {
      this.logger.warn('No phone code provider is set: phone sign-in is off');
    } else {
      this.logger.warn(
        'No phone code provider is set: codes are logged, not sent',
      );
    }
  }

  /** The channel a code travels on, as the API names it. */
  get channel(): PhoneCodeChannel {
    return this.transport?.name ?? this.dryRunChannel;
  }

  /**
   * Whether a code asked for now would get anywhere: to a provider, or
   * outside production to the log.
   */
  canSend(): boolean {
    return !!this.transport || !this.production;
  }

  /**
   * `sent` when a provider accepted the message (and will charge for it),
   * `logged` for a dry run. Rejects with a `PhoneCodeDeliveryError`.
   */
  async send(message: OutgoingPhoneCode): Promise<'sent' | 'logged'> {
    if (!this.transport) {
      if (this.production) {
        throw new PhoneCodeDeliveryError(
          'provider',
          'No phone code provider is configured',
        );
      }
      // `code=` keeps the one-time code machine-readable, as `[MAIL-DRY]` does.
      this.logger.log(
        `[PHONE-DRY] To: ${message.to} | channel=${this.channel} | code=${message.code}`,
      );
      return 'logged';
    }
    await this.transport.deliver(message);
    this.logger.log(
      `Code sent via ${this.transport.name} to ${maskPhone(message.to)}`,
    );
    return 'sent';
  }
}
