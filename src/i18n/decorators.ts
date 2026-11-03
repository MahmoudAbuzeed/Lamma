import {
  applyDecorators,
  createParamDecorator,
  ExecutionContext,
} from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsIn } from 'class-validator';
import { normalizeLocale, SUPPORTED_LOCALES } from './locale';
import { LocaleCarrier, localeOf } from './request-locale';

type LocaleRequest = LocaleCarrier & { query?: Record<string, unknown> };

/** The locale every server-written text in this response should use. */
export const ReqLocale = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext) =>
    localeOf(ctx.switchToHttp().getRequest<LocaleRequest>()),
);

/** Content language: `?lang=` when given (legacy tags accepted), else the request locale. */
export const Lang = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext) => {
    const req = ctx.switchToHttp().getRequest<LocaleRequest>();
    return normalizeLocale(req.query?.lang) ?? localeOf(req);
  },
);

/** DTO property: `ar-EG | ar | en`; legacy `ar-SA` and regional tags are folded before validation. */
export function IsLocale() {
  return applyDecorators(
    Transform(({ value }: { value: unknown }) =>
      typeof value === 'string' ? (normalizeLocale(value) ?? value) : value,
    ),
    IsIn(SUPPORTED_LOCALES, { message: 'LOCALE_UNSUPPORTED' }),
  );
}

/** Optional content filter: `?lang=` normalized, undefined when absent (means "all languages"). */
export const OptionalLang = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext) =>
    normalizeLocale(ctx.switchToHttp().getRequest<LocaleRequest>().query?.lang),
);
