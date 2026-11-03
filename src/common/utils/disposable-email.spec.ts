import { createRequire } from 'module';
import { isDisposableEmail } from './disposable-email';

const load = createRequire(__filename);
const exact = new Set(load('disposable-email-domains') as string[]);
const wildcards = load('disposable-email-domains/wildcard.json') as string[];

describe('isDisposableEmail', () => {
  it('blocks domains on the exact list', () => {
    expect(isDisposableEmail('someone@mailinator.com')).toBe(true);
  });

  it('normalizes case, whitespace and sub-addressing first', () => {
    expect(isDisposableEmail('  Some.One+tag@MAILINATOR.COM ')).toBe(true);
  });

  it('blocks a wildcard domain and its subdomains', () => {
    const w = wildcards.find((d) => !exact.has(`deep.${d}`))!;
    expect(w).toBeDefined();
    expect(isDisposableEmail(`a@${w}`)).toBe(true);
    expect(isDisposableEmail(`a@deep.${w}`)).toBe(true);
    expect(isDisposableEmail(`a@not${w}`)).toBe(exact.has(`not${w}`));
  });

  it.each(['a@gmail.com', 'a@googlemail.com', 'a@outlook.com', 'a@lamma.app'])(
    'allows %s',
    (email) => {
      expect(isDisposableEmail(email)).toBe(false);
    },
  );

  it.each(['', 'no-at-sign', '@', 'a@'])(
    'treats %j as not disposable',
    (email) => {
      expect(isDisposableEmail(email)).toBe(false);
    },
  );
});
