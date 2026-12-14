import { maskPhone } from '../../common/utils/phone';
import { signInCodeSms } from '../sms-text';
import {
  PhoneCodeDeliveryError,
  type OutgoingPhoneCode,
  type PhoneCodeTransport,
} from './phone-code-transport';

const TIMEOUT_MS = 5_000;
const RETRY_AFTER_MS = 500;

// Twilio's codes, from its error reference (twilio.com/docs/api/errors).
/** Not a number a text can go to: malformed, a landline, or one that sent STOP. */
const RECIPIENT_CODES = new Set([21211, 21610, 21614, 21635]);
/** Over the request rate: Twilio did not process it and asks for another try. */
const TRANSIENT_CODES = new Set([20429]);

const MESSAGING_SERVICE_SID = /^MG[0-9a-fA-F]{32}$/;

export interface TwilioSmsOptions {
  accountSid: string;
  authToken: string;
  /**
   * Who the text comes from: a sender name (up to 11 letters and digits), a
   * Twilio number in E.164, or a Messaging Service SID (`MG…`).
   */
  from: string;
}

type Attempt =
  | { ok: true }
  | { ok: false; retryable: boolean; error: PhoneCodeDeliveryError };

interface TwilioErrorBody {
  code?: number;
  message?: string;
}

/**
 * Twilio's Programmable Messaging API, sending the code as a plain text
 * message (https://www.twilio.com/docs/messaging/api/message-resource).
 *
 * Creating a message has no idempotency key and every accepted one is
 * charged, so a request that got no answer is never repeated: only a refusal
 * Twilio marks as temporary is tried once more.
 */
export class TwilioSmsTransport implements PhoneCodeTransport {
  readonly name = 'sms' as const;
  private readonly endpoint: string;
  private readonly authorization: string;

  constructor(
    private readonly options: TwilioSmsOptions,
    private readonly sleep: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
  ) {
    this.endpoint = `https://api.twilio.com/2010-04-01/Accounts/${options.accountSid}/Messages.json`;
    this.authorization = `Basic ${Buffer.from(
      `${options.accountSid}:${options.authToken}`,
    ).toString('base64')}`;
  }

  async deliver(message: OutgoingPhoneCode): Promise<void> {
    const form = new URLSearchParams({
      To: message.to,
      Body: signInCodeSms(message.code, message.locale),
    });
    if (MESSAGING_SERVICE_SID.test(this.options.from)) {
      form.set('MessagingServiceSid', this.options.from);
    } else {
      form.set('From', this.options.from);
    }
    const body = form.toString();

    let outcome = await this.attempt(body, message.to);
    if (!outcome.ok && outcome.retryable) {
      await this.sleep(RETRY_AFTER_MS);
      outcome = await this.attempt(body, message.to);
    }
    if (!outcome.ok) throw outcome.error;
  }

  private async attempt(body: string, to: string): Promise<Attempt> {
    let res: Response;
    try {
      res = await fetch(this.endpoint, {
        method: 'POST',
        headers: {
          authorization: this.authorization,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        retryable: false,
        error: new PhoneCodeDeliveryError(
          'timeout',
          `Twilio gave no answer: ${reason}`,
        ),
      };
    }
    if (res.ok) return { ok: true };

    const twilio = await errorBody(res);
    const code = twilio?.code;
    const masked = maskPhone(to);
    const detail = [
      code === undefined ? null : `#${code}`,
      twilio?.message ?? res.statusText,
    ]
      .filter(Boolean)
      .join(' ')
      // Twilio names the recipient in some refusals, with or without the `+`.
      .split(to)
      .join(masked)
      .split(to.slice(1))
      .join(masked);
    const recipient = code !== undefined && RECIPIENT_CODES.has(code);
    return {
      ok: false,
      retryable:
        res.status === 429 ||
        res.status >= 500 ||
        (code !== undefined && TRANSIENT_CODES.has(code)),
      error: new PhoneCodeDeliveryError(
        recipient ? 'recipient' : 'provider',
        `Twilio ${res.status} ${detail}`,
      ),
    };
  }
}

async function errorBody(res: Response): Promise<TwilioErrorBody | undefined> {
  try {
    const json = (await res.json()) as TwilioErrorBody | null;
    if (!json || typeof json !== 'object') return undefined;
    return {
      code: typeof json.code === 'number' ? json.code : undefined,
      message: typeof json.message === 'string' ? json.message : undefined,
    };
  } catch {
    return undefined;
  }
}
