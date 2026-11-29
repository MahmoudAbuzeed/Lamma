import { randomUUID } from 'crypto';
import type { MailTransport, OutgoingMail } from './mail-transport';

const ENDPOINT = 'https://api.resend.com/emails';
const TIMEOUT_MS = 10_000;
/** Waits before the second and third attempt when Resend sends no Retry-After. */
const BACKOFF_MS = [1_000, 3_000];
const MAX_RETRY_AFTER_MS = 10_000;

type Attempt =
  | { ok: true }
  | { ok: false; retryable: boolean; retryAfterMs?: number; error: Error };

/**
 * Resend's HTTP API (https://resend.com/docs/api-reference/emails/send-email).
 *
 * Every attempt of one message carries the same Idempotency-Key, so a retry after a
 * timeout whose first request did go through is not sent a second time. 409 is
 * retried because Resend answers it while the first request with that key is still
 * being processed.
 */
export class ResendTransport implements MailTransport {
  readonly name = 'resend';

  constructor(
    private readonly apiKey: string,
    private readonly sleep: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  async deliver(mail: OutgoingMail): Promise<void> {
    const idempotencyKey = randomUUID();
    const body = JSON.stringify({
      from: mail.from,
      to: [mail.to],
      subject: mail.subject,
      html: mail.html,
      ...(mail.text && { text: mail.text }),
      ...(mail.replyTo && { reply_to: mail.replyTo }),
    });
    for (let attempt = 0; ; attempt++) {
      const outcome = await this.attempt(body, idempotencyKey);
      if (outcome.ok) return;
      if (!outcome.retryable || attempt >= BACKOFF_MS.length) {
        throw outcome.error;
      }
      await this.sleep(outcome.retryAfterMs ?? BACKOFF_MS[attempt]);
    }
  }

  private async attempt(
    body: string,
    idempotencyKey: string,
  ): Promise<Attempt> {
    let res: Response;
    try {
      res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          'content-type': 'application/json',
          'idempotency-key': idempotencyKey,
        },
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        retryable: true,
        error: new Error(`Resend unreachable: ${reason}`),
      };
    }
    if (res.ok) return { ok: true };
    return {
      ok: false,
      retryable: res.status === 409 || res.status === 429 || res.status >= 500,
      retryAfterMs: retryAfterMs(res.headers.get('retry-after')),
      error: new Error(`Resend ${res.status} ${await errorDetail(res)}`),
    };
  }
}

/** `retry-after` in seconds; an HTTP date or garbage falls back to the backoff. */
function retryAfterMs(header: string | null): number | undefined {
  if (header === null || header.trim() === '') return undefined;
  const seconds = Number(header);
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;
  return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
}

/** Resend errors are `{ statusCode, name, message }`. */
async function errorDetail(res: Response): Promise<string> {
  try {
    const json = (await res.json()) as { name?: string; message?: string };
    const parts = [json.name, json.message].filter(Boolean);
    if (parts.length) return parts.join(': ');
  } catch {
    // Not JSON; fall through to the status text.
  }
  return res.statusText || 'error';
}
