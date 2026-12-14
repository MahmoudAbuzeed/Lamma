import { SUPPORTED_LOCALES } from '../i18n';
import { signInCodeSms, smsParts } from './sms-text';

describe('smsParts', () => {
  it('counts 160 places for plain Latin and 153 a part past that', () => {
    expect(smsParts('')).toBe(1);
    expect(smsParts('a'.repeat(160))).toBe(1);
    expect(smsParts('a'.repeat(161))).toBe(2);
    expect(smsParts('a'.repeat(306))).toBe(2);
    expect(smsParts('a'.repeat(307))).toBe(3);
  });

  it('counts two places for the characters the GSM alphabet escapes', () => {
    expect(smsParts(`${'a'.repeat(158)}€`)).toBe(1);
    expect(smsParts(`${'a'.repeat(159)}€`)).toBe(2);
    expect(smsParts(`${'a'.repeat(158)}[]`)).toBe(2);
  });

  it('counts 70 characters once anything is outside the GSM alphabet', () => {
    expect(smsParts('ك'.repeat(70))).toBe(1);
    expect(smsParts('ك'.repeat(71))).toBe(2);
    expect(smsParts(`${'a'.repeat(69)}ك`)).toBe(1);
    expect(smsParts(`${'a'.repeat(70)}ك`)).toBe(2);
    expect(smsParts('ك'.repeat(134))).toBe(2);
    expect(smsParts('ك'.repeat(135))).toBe(3);
  });

  it('counts an emoji as the two units it is sent as', () => {
    expect(smsParts(`${'a'.repeat(68)}🎈`)).toBe(1);
    expect(smsParts(`${'a'.repeat(69)}🎈`)).toBe(2);
  });
});

describe('signInCodeSms', () => {
  it.each(SUPPORTED_LOCALES)(
    'fits one message in %s, with the code, the sender and how long it works',
    (locale) => {
      const text = signInCodeSms('482913', locale);
      expect(smsParts(text)).toBe(1);
      expect(text).toContain('482913');
      expect(text).toContain('10');
      // Egypt's operators turn away a code whose text names no sender.
      expect(text).toMatch(/^(Lamma|لمّة): /);
      expect(text).not.toMatch(/[{}]/);
    },
  );

  it('writes each language in its own words', () => {
    expect(signInCodeSms('482913', 'en')).toBe(
      'Lamma: your sign-in code is 482913. It works for 10 minutes. Do not share it.',
    );
    expect(signInCodeSms('482913', 'ar-EG')).toContain('كود الدخول 482913');
    expect(signInCodeSms('482913', 'ar')).toContain('رمز الدخول 482913');
  });
});
