import { normalizeEmail } from './normalize-email';
import {
  isPlaceholderEmail,
  phonePlaceholderEmail,
  realEmail,
} from './placeholder-email';

describe('isPlaceholderEmail', () => {
  it.each([
    'guest+2f1c@guest.invalid',
    'bot@system.invalid',
    'architecto-abc@staff.invalid',
    '0b0e8a52-8a44-4a0c-9d0e-3a1f6c1f7a11@phone.invalid',
    'x@INVALID',
    'x@Phone.Invalid',
  ])('%s has no mailbox', (email) => {
    expect(isPlaceholderEmail(email)).toBe(true);
    expect(realEmail(email)).toBeNull();
  });

  it.each([
    'a@example.com',
    'tester1@dev.local',
    'someone@mail.test',
    'invalid@gmail.com',
    'a@notinvalid',
    'a@invalid.com',
  ])('%s is a real address', (email) => {
    expect(isPlaceholderEmail(email)).toBe(false);
    expect(realEmail(email)).toBe(email);
  });
});

describe('phonePlaceholderEmail', () => {
  it('is a placeholder, different every time', () => {
    const a = phonePlaceholderEmail();
    const b = phonePlaceholderEmail();
    expect(isPlaceholderEmail(a)).toBe(true);
    expect(a).not.toBe(b);
  });

  it('survives normalization, so two phone accounts never share a normalized email', () => {
    const email = phonePlaceholderEmail();
    expect(normalizeEmail(email)).toBe(email);
  });
});
