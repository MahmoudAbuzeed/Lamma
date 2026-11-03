import { hasMessage, t } from '../i18n';

interface ModeLike {
  slug: string | null;
  isOfficial: boolean;
  name: string;
  description: string | null;
}

/**
 * Official modes are stored in English; their display name and description
 * come from the catalogue in the caller's locale. User-made modes are returned
 * as written.
 */
export function localizeMode<T extends ModeLike>(mode: T, locale: unknown): T {
  if (!mode.isOfficial || !mode.slug) return mode;
  const nameKey = `modes.${mode.slug}.name`;
  const descriptionKey = `modes.${mode.slug}.description`;
  if (!hasMessage(nameKey)) return mode;
  return {
    ...mode,
    name: t(locale, nameKey),
    description: hasMessage(descriptionKey)
      ? t(locale, descriptionKey)
      : mode.description,
  };
}
