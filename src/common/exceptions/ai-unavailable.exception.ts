import { ServiceUnavailableException } from '@nestjs/common';
import { coded } from '../../i18n';

/**
 * Thrown when the AI provider (Anthropic) is unavailable to US — NOT the user's
 * fault and NOT a plan limit. The two triggers are:
 *   1. The Anthropic ACCOUNT is out of credit / the key is dead (a 400
 *      "credit balance too low" or 401 auth error), or the API is overloaded
 *      (429/529) even after the SDK's retries.
 *   2. An operator flipped the `ai_enabled` kill-switch off, or the in-memory
 *      circuit-breaker is open after seeing one of the above.
 *
 * Carries a distinct `code` (AI_UNAVAILABLE) so the client can show a
 * non-blocking "AI is temporarily unavailable" banner instead of a generic
 * error or an upgrade nudge — this must never read as "you ran out" or
 * "upgrade to continue". A more specific operator note travels in `details`.
 */
export const AI_UNAVAILABLE_CODE = 'AI_UNAVAILABLE';

export class AiUnavailableException extends ServiceUnavailableException {
  constructor(detail?: string) {
    super({
      ...coded(
        'AI_UNAVAILABLE',
        undefined,
        detail ? { details: [detail] } : {},
      ),
      error: 'AI Unavailable',
    });
  }
}
