import { ForbiddenException } from '@nestjs/common';

/**
 * Thrown when a free user hits a Pro-gated action (e.g. a second system-design
 * generation after their one free "taste"). Carries a distinct `code` so the
 * client can show an "Upgrade to Pro" prompt instead of the generic
 * out-of-credits modal — they're different conversion moments.
 */
export const UPGRADE_REQUIRED_CODE = 'UPGRADE_REQUIRED';

export class UpgradeRequiredException extends ForbiddenException {
  constructor(message = 'Upgrade to Pro to continue.') {
    super({
      statusCode: 403,
      error: 'Upgrade Required',
      code: UPGRADE_REQUIRED_CODE,
      message,
    });
  }
}
