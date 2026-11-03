export interface VoiceChoice {
  id: string;
  locale: string;
  gender: 'male' | 'female';
  label: string;
}

/** Azure neural voices per locale. The first entry per locale is the host default. */
export const VOICES: VoiceChoice[] = [
  { id: 'ar-EG-ShakirNeural', locale: 'ar-EG', gender: 'male', label: 'شاكر' },
  { id: 'ar-EG-SalmaNeural', locale: 'ar-EG', gender: 'female', label: 'سلمى' },
  { id: 'ar-SA-HamedNeural', locale: 'ar-SA', gender: 'male', label: 'حامد' },
  {
    id: 'ar-SA-ZariyahNeural',
    locale: 'ar-SA',
    gender: 'female',
    label: 'زارية',
  },
  { id: 'en-US-GuyNeural', locale: 'en', gender: 'male', label: 'Guy' },
  { id: 'en-US-JennyNeural', locale: 'en', gender: 'female', label: 'Jenny' },
];

export function defaultVoice(locale: string): VoiceChoice {
  return VOICES.find((v) => v.locale === locale) ?? VOICES[0];
}

export function voiceById(id: string): VoiceChoice | undefined {
  return VOICES.find((v) => v.id === id);
}

export const AZURE_LOCALE: Record<string, string> = {
  'ar-EG': 'ar-EG',
  'ar-SA': 'ar-SA',
  en: 'en-US',
};
