import { openSecret, sealSecret } from './secret-box';

describe('secret-box', () => {
  const pepper = process.env.IDENTITY_HASH_PEPPER;
  beforeEach(() => {
    process.env.IDENTITY_HASH_PEPPER = 'p'.repeat(40);
  });
  afterAll(() => {
    if (pepper === undefined) delete process.env.IDENTITY_HASH_PEPPER;
    else process.env.IDENTITY_HASH_PEPPER = pepper;
  });

  it('opens what it sealed, and never stores the plain text', () => {
    const sealed = sealSecret('r.refresh-token', 'apple');
    expect(sealed).toMatch(/^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(sealed).not.toContain('refresh-token');
    expect(openSecret(sealed, 'apple')).toBe('r.refresh-token');
  });

  it('seals the same value differently each time', () => {
    expect(sealSecret('same', 'apple')).not.toBe(sealSecret('same', 'apple'));
  });

  it('does not open under another purpose or another pepper', () => {
    const sealed = sealSecret('secret', 'apple');
    expect(openSecret(sealed, 'google')).toBeNull();
    process.env.IDENTITY_HASH_PEPPER = 'q'.repeat(40);
    expect(openSecret(sealed, 'apple')).toBeNull();
  });

  it('refuses a changed or foreign value', () => {
    const [v, iv, tag, body] = sealSecret('secret', 'apple').split('.');
    const flipped = body.startsWith('A')
      ? `B${body.slice(1)}`
      : `A${body.slice(1)}`;
    expect(openSecret([v, iv, tag, flipped].join('.'), 'apple')).toBeNull();
    expect(openSecret(['v2', iv, tag, body].join('.'), 'apple')).toBeNull();
    expect(openSecret('plain-text', 'apple')).toBeNull();
    expect(openSecret('', 'apple')).toBeNull();
  });

  it('works without a pepper, as the identity hashes do in development', () => {
    delete process.env.IDENTITY_HASH_PEPPER;
    expect(openSecret(sealSecret('dev', 'apple'), 'apple')).toBe('dev');
  });

  it('keeps an empty secret apart from a refusal', () => {
    expect(openSecret(sealSecret('', 'apple'), 'apple')).toBe('');
  });
});
