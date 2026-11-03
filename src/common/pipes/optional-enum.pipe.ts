import {
  ArgumentMetadata,
  BadRequestException,
  PipeTransform,
} from '@nestjs/common';
import { coded } from '../../i18n';

/**
 * Validates a single optional query parameter against a fixed set of values.
 * Used where a `@Query()` DTO would also reject the route's other query params
 * under `forbidNonWhitelisted`. Empty means absent.
 */
export class OptionalEnumPipe<T extends string> implements PipeTransform<
  unknown,
  T | undefined
> {
  private readonly values: readonly string[];

  constructor(values: Record<string, T> | readonly T[]) {
    this.values = Array.isArray(values) ? values : Object.values(values);
  }

  transform(value: unknown, meta: ArgumentMetadata): T | undefined {
    if (value === undefined || value === '') return undefined;
    if (typeof value === 'string' && this.values.includes(value))
      return value as T;
    throw new BadRequestException(
      coded('VALIDATION', undefined, {
        details: [
          `${meta.data ?? 'value'} must be one of the following values: ${this.values.join(', ')}`,
        ],
      }),
    );
  }
}
