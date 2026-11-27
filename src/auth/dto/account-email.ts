import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsEmail } from 'class-validator';

/**
 * An address as it is stored and looked up: trimmed and lowercased, with the
 * dots and `+tag` kept (`normalizeEmail` folds those for the duplicate check).
 */
export function accountEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

/**
 * DTO property: an account's email. Folded before validation, so
 * `Ahmed@Example.com` at sign-up and `ahmed@example.com` at login are one
 * account: `User.email` is matched exactly.
 */
export function IsAccountEmail() {
  return applyDecorators(
    Transform(({ value }: { value: unknown }) =>
      typeof value === 'string' ? accountEmail(value) : value,
    ),
    IsEmail(),
  );
}
