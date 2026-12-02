/** What Architecto puts in a token it signs for Lamma admin (its `lamma-bridge`). */
export const STAFF_TOKEN_TYPE = 'lamma_admin';
export const STAFF_AUDIENCE = 'lamma-admin';
export const ARCHITECTO_PROVIDER = 'architecto';

/** Staff users get an address that can never receive mail or sign in. */
export const STAFF_EMAIL_DOMAIN = 'staff.invalid';
export const STAFF_SIGNUP_SOURCE = 'architecto_staff';

/** Injection token for the key set that verifies Architecto's signatures. */
export const ARCHITECTO_KEYS = Symbol('ARCHITECTO_KEYS');
