import { ServiceUnavailableException } from '@nestjs/common';

/**
 * Thrown when the AI provider (Anthropic) is unavailable to US — NOT the user's
 * fault and NOT a plan limit. The two triggers are:
 *   1. The Anthropic ACCOUNT is out of credit / the key is dead (a 400
 *      "credit balance too low" or 401 auth error), or the API is overloaded
 *      (429/529) even after the SDK's retries.
 *   2. An operator flipped the `ai_enabled` kill-switch off, or the in-memory
 *      circuit-breaker is open after seeing one of the above.
 *
 * Carries a distinct `code` (AI_UNAVAILABLE) + a curated, honest message so the
 * client can show a non-blocking "AI is temporarily unavailable" banner instead
 * of a generic error or an upgrade nudge — this must never read as "you ran out"
 * or "upgrade to continue". Because it is an HttpException with a `code`, the
 * shared SSE writer (`writeSseError`) passes its message + code straight through.
 */
export const AI_UNAVAILABLE_CODE = 'AI_UNAVAILABLE';

export const AI_UNAVAILABLE_MESSAGE =
  'AI features are temporarily unavailable. This is on our side — please try again shortly.';

export class AiUnavailableException extends ServiceUnavailableException {
  constructor(message: string = AI_UNAVAILABLE_MESSAGE) {
    super({
      statusCode: 503,
      error: 'AI Unavailable',
      code: AI_UNAVAILABLE_CODE,
      message,
    });
  }
}
