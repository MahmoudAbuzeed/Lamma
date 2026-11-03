import { Locale, toLocale } from '../i18n';

export interface VoiceChoice {
  id: string;
  locale: Locale;
  gender: 'male' | 'female';
  label: string;
}

/**
 * Azure neural voices per locale. The first entry per locale is the host
 * default. Azure has no fusha-specific voice; its Saudi voices read Modern
 * Standard Arabic cleanly, so they serve the `ar` locale.
 */
export const VOICES: VoiceChoice[] = [
  { id: 'ar-EG-ShakirNeural', locale: 'ar-EG', gender: 'male', label: 'شاكر' },
  { id: 'ar-EG-SalmaNeural', locale: 'ar-EG', gender: 'female', label: 'سلمى' },
  { id: 'ar-SA-HamedNeural', locale: 'ar', gender: 'male', label: 'حامد' },
  {
    id: 'ar-SA-ZariyahNeural',
    locale: 'ar',
    gender: 'female',
    label: 'زارية',
  },
  { id: 'en-US-GuyNeural', locale: 'en', gender: 'male', label: 'Guy' },
  { id: 'en-US-JennyNeural', locale: 'en', gender: 'female', label: 'Jenny' },
];

export function defaultVoice(locale: unknown): VoiceChoice {
  const wanted = toLocale(locale);
  return VOICES.find((v) => v.locale === wanted) ?? VOICES[0];
}

export function voiceById(id: string): VoiceChoice | undefined {
  return VOICES.find((v) => v.id === id);
}

export const AZURE_LOCALE: Record<Locale, string> = {
  'ar-EG': 'ar-EG',
  ar: 'ar-SA',
  en: 'en-US',
};
