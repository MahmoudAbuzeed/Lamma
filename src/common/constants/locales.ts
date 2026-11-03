export const SUPPORTED_LOCALES = ['ar-EG', 'ar-SA', 'en'] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'ar-EG';
