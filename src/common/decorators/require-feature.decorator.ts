import { SetMetadata } from '@nestjs/common';

/** Metadata key holding the feature-flag key a route/controller requires. */
export const FEATURE_FLAG_KEY = 'feature_flag_key';

/**
 * Marks a controller (or route) as gated behind a feature flag.
 * Use together with `FeatureFlagGuard`:
 *
 *   @UseGuards(FeatureFlagGuard)
 *   @RequireFeature('interview')
 *   @Controller('interview')
 *   export class InterviewController { ... }
 *
 * When the flag is disabled the guard returns 403 for everyone except admins
 * (mirroring the frontend `FlaggedRoute` admin-preview bypass).
 */
export const RequireFeature = (flag: string) =>
  SetMetadata(FEATURE_FLAG_KEY, flag);
