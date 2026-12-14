import { maskPhone } from '../../common/utils/phone';
import {
  PhoneCodeDeliveryError,
  type OutgoingPhoneCode,
  type PhoneCodeTransport,
} from './phone-code-transport';

const TIMEOUT_MS = 5_000;
const RETRY_AFTER_MS = 500;

// Meta's codes, from its Cloud API error reference. It asks callers to go by
// `error.code`, not by the HTTP status.
/** This number cannot be reached: not on WhatsApp, or the sender itself. */
const RECIPIENT_CODES = new Set([131021, 131026]);
/** Downtime and rate limits: worth one more attempt. */
const TRANSIENT_CODES = new Set([
  1, 2, 4, 80007, 130429, 131000, 131016, 133004,
]);

export interface WhatsAppCloudOptions {
  accessToken: string;
  phoneNumberId: string;
  /** Name of the approved authentication template. */
  template: string;
  /** The template's language code for each language the app speaks. */
  languages: { ar: string; en: string };
  /** Graph API version, e.g. `v26.0`. */
  graphVersion: string;
}

type Attempt =
  | { ok: true }
  | { ok: false; retryable: boolean; error: PhoneCodeDeliveryError };

interface MetaErrorBody {
  error?: {
    message?: string;
    code?: number;
    error_data?: { details?: string };
    fbtrace_id?: string;
  };
}

/**
 * Meta's WhatsApp Cloud API, sending an authentication template
 * (https://developers.facebook.com/docs/whatsapp/business-management-api/authentication-templates).
 *
 * The API has no idempotency key and every accepted message is charged, so a
 * request that got no answer is never repeated: only a refusal Meta marks as
 * temporary is tried once more.
 */
export class WhatsAppCloudTransport implements PhoneCodeTransport {
  readonly name = 'whatsapp' as const;
  private readonly endpoint: string;

  constructor(
    private readonly options: WhatsAppCloudOptions,
    private readonly sleep: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
  ) {
    this.endpoint = `https://graph.facebook.com/${options.graphVersion}/${options.phoneNumberId}/messages`;
  }

  async deliver(message: OutgoingPhoneCode): Promise<void> {
    const to = message.to.replace(/^\+/, '');
    // An authentication template takes the code twice: in the body, and as
    // the value its copy-code button hands to the clipboard.
    const body = JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'template',
      template: {
        name: this.options.template,
        language: {
          code:
            message.locale === 'en'
              ? this.options.languages.en
              : this.options.languages.ar,
        },
        components: [
          {
            type: 'body',
            parameters: [{ type: 'text', text: message.code }],
          },
          {
            type: 'button',
            sub_type: 'url',
            index: '0',
            parameters: [{ type: 'text', text: message.code }],
          },
        ],
      },
    });

    let outcome = await this.attempt(body, to);
    if (!outcome.ok && outcome.retryable) {
      await this.sleep(RETRY_AFTER_MS);
      outcome = await this.attempt(body, to);
    }
    if (!outcome.ok) throw outcome.error;
  }

  private async attempt(body: string, to: string): Promise<Attempt> {
    let res: Response;
    try {
      res = await fetch(this.endpoint, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.options.accessToken}`,
          'content-type': 'application/json',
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
          `WhatsApp gave no answer: ${reason}`,
        ),
      };
    }
    if (res.ok) return { ok: true };

    const meta = await errorBody(res);
    const code = meta?.code;
    const detail = [
      code === undefined ? null : `#${code}`,
      meta?.error_data?.details ?? meta?.message ?? res.statusText,
      meta?.fbtrace_id ? `(trace ${meta.fbtrace_id})` : null,
    ]
      .filter(Boolean)
      .join(' ')
      // Meta may echo the recipient back in its wording.
      .split(to)
      .join(maskPhone(`+${to}`));
    const recipient = code !== undefined && RECIPIENT_CODES.has(code);
    return {
      ok: false,
      retryable:
        code === undefined
          ? res.status === 429 || res.status >= 500
          : TRANSIENT_CODES.has(code),
      error: new PhoneCodeDeliveryError(
        recipient ? 'recipient' : 'provider',
        `WhatsApp ${res.status} ${detail}`,
      ),
    };
  }
}

async function errorBody(res: Response): Promise<MetaErrorBody['error']> {
  try {
    const json = (await res.json()) as MetaErrorBody;
    const code = json?.error?.code;
    return json?.error
      ? {
          ...json.error,
          code: typeof code === 'number' ? code : undefined,
        }
      : undefined;
  } catch {
    return undefined;
  }
}
