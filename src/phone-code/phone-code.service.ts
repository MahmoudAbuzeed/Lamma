import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { maskPhone } from '../common/utils/phone';
import {
  PhoneCodeDeliveryError,
  type OutgoingPhoneCode,
  type PhoneCodeTransport,
} from './transports/phone-code-transport';
import { WhatsAppCloudTransport } from './transports/whatsapp-cloud.transport';

/** Fail-closed: every code is paid for, so a missing row means off. */
export const PHONE_AUTH_FLAG = 'phone_auth';

const WHATSAPP_KEYS = [
  'WHATSAPP_ACCESS_TOKEN',
  'WHATSAPP_PHONE_NUMBER_ID',
  'WHATSAPP_OTP_TEMPLATE',
] as const;

/** WhatsApp when its token, number id and template are all set, else none. */
function pickTransport(
  config: ConfigService,
  logger: Logger,
): PhoneCodeTransport | null {
  const [accessToken, phoneNumberId, template] = WHATSAPP_KEYS.map((key) =>
    config.get<string>(key),
  );
  if (!accessToken || !phoneNumberId || !template) {
    const missing = WHATSAPP_KEYS.filter((key) => !config.get<string>(key));
    if (missing.length < WHATSAPP_KEYS.length) {
      logger.warn(`WhatsApp codes are off: ${missing.join(', ')} not set`);
    }
    return null;
  }
  return new WhatsAppCloudTransport({
    accessToken,
    phoneNumberId,
    template,
    languages: {
      ar: config.get<string>('WHATSAPP_OTP_LANG_AR') || 'ar',
      en: config.get<string>('WHATSAPP_OTP_LANG_EN') || 'en',
    },
    graphVersion: config.get<string>('WHATSAPP_GRAPH_VERSION') || 'v26.0',
  });
}

/** Sends a sign-in code to a phone number over whichever provider is set up. */
@Injectable()
export class PhoneCodeService {
  private readonly logger = new Logger(PhoneCodeService.name);
  private readonly transport: PhoneCodeTransport | null;
  private readonly production: boolean;

  constructor(config: ConfigService) {
    this.production = config.get<string>('NODE_ENV') === 'production';
    this.transport = pickTransport(config, this.logger);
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
  get channel(): string {
    return this.transport?.name ?? 'whatsapp';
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
