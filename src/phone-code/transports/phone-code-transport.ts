import type { Locale } from '../../i18n';

/** One sign-in code ready for a provider. */
export interface OutgoingPhoneCode {
  /** E.164, e.g. `+201001234567`. */
  to: string;
  code: string;
  locale: Locale;
}

/**
 * Why a provider did not take a code:
 * - `recipient`: this number cannot get one on this channel; nothing was sent.
 * - `provider`: the provider refused or failed; nothing was sent.
 * - `timeout`: no answer came in time, so the message may still be delivered.
 */
export type PhoneCodeFailure = 'recipient' | 'provider' | 'timeout';

export class PhoneCodeDeliveryError extends Error {
  constructor(
    readonly kind: PhoneCodeFailure,
    message: string,
  ) {
    super(message);
    this.name = 'PhoneCodeDeliveryError';
  }
}

export interface PhoneCodeTransport {
  /** The channel, named in the logs and in the API's answer: `whatsapp`. */
  readonly name: string;
  /**
   * Resolves once the provider accepted the message; rejects with a
   * `PhoneCodeDeliveryError` otherwise.
   */
  deliver(message: OutgoingPhoneCode): Promise<void>;
}
