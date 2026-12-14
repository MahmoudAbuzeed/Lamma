import { OTP_TTL_MS } from '../auth/otp';
import { t, type Locale } from '../i18n';

// GSM 03.38, the alphabet a text message is sent in when every character
// fits it; the second set costs two places each.
const GSM7 = new Set(
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?' +
    '¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà',
);
const GSM7_ESCAPED = new Set('^{}\\[~]|€');

/**
 * How many messages an operator bills a text as: 160 places in the GSM
 * alphabet, 70 characters when anything in it (Arabic, an emoji) is outside
 * it, and 153 or 67 per part once it has to be split.
 */
export function smsParts(text: string): number {
  let places = 0;
  let gsm = true;
  for (const char of text) {
    if (GSM7.has(char)) places += 1;
    else if (GSM7_ESCAPED.has(char)) places += 2;
    else {
      gsm = false;
      break;
    }
  }
  if (gsm) return places <= 160 ? 1 : Math.ceil(places / 153);
  return text.length <= 70 ? 1 : Math.ceil(text.length / 67);
}

/** The text message that carries a sign-in code. */
export function signInCodeSms(code: string, locale: Locale): string {
  return t(locale, 'sms.sign_in_code', { code, mins: OTP_TTL_MS / 60_000 });
}
