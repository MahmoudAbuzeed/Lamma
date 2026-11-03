import { normalizeEmail, normalizedEmailRoot } from './normalize-email';

describe('normalizeEmail', () => {
  it('lowercases and trims', () => {
    expect(normalizeEmail('  Bob@Example.COM ')).toBe('bob@example.com');
  });

  it('strips gmail dots and +tags and folds googlemail → gmail', () => {
    expect(normalizeEmail('y.o.u+promo@gmail.com')).toBe('you@gmail.com');
    expect(normalizeEmail('you@googlemail.com')).toBe('you@gmail.com');
    expect(normalizeEmail('Y.O.U@GoogleMail.com')).toBe('you@gmail.com');
  });

  it('collapses all gmail alias variants to one identity', () => {
    const variants = [
      'jane.doe@gmail.com',
      'janedoe@gmail.com',
      'jane.doe+netflix@gmail.com',
      'j.a.n.e.d.o.e@googlemail.com',
    ];
    const normalized = new Set(variants.map(normalizeEmail));
    expect(normalized.size).toBe(1);
    expect([...normalized][0]).toBe('janedoe@gmail.com');
  });

  it('keeps dots for non-gmail providers but strips +tags', () => {
    expect(normalizeEmail('first.last@outlook.com')).toBe(
      'first.last@outlook.com',
    );
    expect(normalizeEmail('first.last+tag@outlook.com')).toBe(
      'first.last@outlook.com',
    );
  });

  it('does not merge different people at the same non-gmail domain', () => {
    expect(normalizeEmail('john@yahoo.com')).not.toBe(
      normalizeEmail('johnny@yahoo.com'),
    );
  });

  it('is a no-op for malformed input', () => {
    expect(normalizeEmail('not-an-email')).toBe('not-an-email');
  });
});

describe('normalizedEmailRoot', () => {
  it('returns the canonical local part', () => {
    expect(normalizedEmailRoot('a.b+tag@gmail.com')).toBe('ab');
    expect(normalizedEmailRoot('bob@outlook.com')).toBe('bob');
  });
});
