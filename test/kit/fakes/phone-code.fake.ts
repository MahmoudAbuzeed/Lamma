import {
  PhoneCodeDeliveryError,
  type OutgoingPhoneCode,
  type PhoneCodeChannel,
  type PhoneCodeFailure,
} from '../../../src/phone-code/transports/phone-code-transport';

/**
 * Stands in for PhoneCodeService: keeps every code instead of sending it, and
 * can be told to behave like a provider that refuses, fails or goes quiet.
 */
export class FakePhoneCodeService {
  readonly sent: OutgoingPhoneCode[] = [];
  /** Where the server believes its codes go. */
  channel: PhoneCodeChannel = 'sms';
  /** False is production with no provider set. */
  available = true;
  /** `sent` is a message a provider took and charges for; `logged` a dry run. */
  outcome: 'sent' | 'logged' = 'sent';
  private failures: PhoneCodeFailure[] = [];

  canSend(): boolean {
    return this.available;
  }

  /** Makes the next send fail the way a provider can. */
  failNext(kind: PhoneCodeFailure): void {
    this.failures.push(kind);
  }

  send(message: OutgoingPhoneCode): Promise<'sent' | 'logged'> {
    const failure = this.failures.shift();
    // A request that got no answer may still have been delivered.
    if (!failure || failure === 'timeout') this.sent.push(message);
    if (failure) {
      return Promise.reject(
        new PhoneCodeDeliveryError(failure, `fake provider: ${failure}`),
      );
    }
    return Promise.resolve(this.outcome);
  }

  /** The most recent code for a number (E.164). `phone/start` awaits the send, so it is there once that call returns. */
  lastCode(phone: string): string {
    const hit = [...this.sent].reverse().find((m) => m.to === phone);
    if (!hit) throw new Error(`no code sent to ${phone}`);
    return hit.code;
  }

  last(phone: string): OutgoingPhoneCode | undefined {
    return [...this.sent].reverse().find((m) => m.to === phone);
  }

  count(phone: string): number {
    return this.sent.filter((m) => m.to === phone).length;
  }
}
