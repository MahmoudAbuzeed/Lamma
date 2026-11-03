import { ForbiddenException } from '@nestjs/common';
import { coded } from '../../i18n';

/**
 * Thrown when a free user hits a Pro-gated action. Carries a distinct `code`
 * so the client can show an "Upgrade to Pro" prompt instead of a generic
 * error — they are different conversion moments.
 */
export const UPGRADE_REQUIRED_CODE = 'UPGRADE_REQUIRED';

export class UpgradeRequiredException extends ForbiddenException {
  constructor(detail?: string) {
    super({
      ...coded(
        'UPGRADE_REQUIRED',
        undefined,
        detail ? { details: [detail] } : {},
      ),
      error: 'Upgrade Required',
    });
  }
}
