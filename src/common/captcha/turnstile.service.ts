import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FeatureFlagService } from '../../feature-flag/feature-flag.service';

/**
 * Cloudflare Turnstile verification for signup (and optionally high-risk logins).
 * Raises the cost of automated account farming without adding friction for real
 * users (Turnstile is typically invisible).
 *
 * Skips (returns true) when the `signup_captcha` flag is off or when no
 * TURNSTILE_SECRET is configured (local dev), so it's a no-op until the keys are
 * wired. Fail-open on network error to Cloudflare — an outage there must not lock
 * legitimate users out of signup. The `signup_captcha` flag is the real
 * kill-switch.
 */
@Injectable()
export class TurnstileService {
  private readonly logger = new Logger(TurnstileService.name);
  private static readonly VERIFY_URL =
    'https://challenges.cloudflare.com/turnstile/v0/siteverify';

  constructor(
    private readonly config: ConfigService,
    private readonly flags: FeatureFlagService,
  ) {}

  async verify(token: string | undefined, remoteIp?: string): Promise<boolean> {
    if (!this.flags.isEnabled('signup_captcha')) return true;

    const secret = this.config.get<string>('TURNSTILE_SECRET');
    if (!secret) return true; // unconfigured (dev) → skip
    if (!token) return false;

    try {
      const body = new URLSearchParams({ secret, response: token });
      if (remoteIp) body.set('remoteip', remoteIp);

      const res = await fetch(TurnstileService.VERIFY_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body,
      });
      const json = (await res.json()) as { success?: boolean };
      return json.success === true;
    } catch (e) {
      this.logger.warn(
        `Turnstile verify failed, allowing signup: ${String(e)}`,
      );
      return true; // fail-open
    }
  }
}
