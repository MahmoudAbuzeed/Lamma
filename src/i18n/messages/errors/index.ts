import { authErrors } from './auth';
import { commonErrors } from './common';
import { contentErrors } from './content';
import { liveErrors } from './live';
import { mediaErrors } from './media';
import { platformErrors } from './platform';

/** Every error code the API can emit, keyed by `code`, in all three locales. */
export const errors = {
  ...commonErrors,
  ...authErrors,
  ...contentErrors,
  ...liveErrors,
  ...mediaErrors,
  ...platformErrors,
};

export type ErrorCode = keyof typeof errors;
