import { emailHash, hashIp, phoneHash, sha256Hex, subjectHash } from './hash';

describe('hash utils', () => {
  it('emailHash is deterministic and collapses gmail aliases', () => {
    // Same identity (gmail alias) → same hash, so the tombstone matches on
    // re-register regardless of the alias used.
    expect(emailHash('you+a@gmail.com')).toBe(emailHash('y.o.u@gmail.com'));
    // Different identities → different hashes.
    expect(emailHash('a@example.com')).not.toBe(emailHash('b@example.com'));
  });

  it('hashIp is deterministic and non-reversible (64 hex chars)', () => {
    const h = hashIp('203.0.113.7');
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(hashIp('203.0.113.7')).toBe(h);
    expect(h).not.toContain('203.0.113.7');
  });

  it('phoneHash is deterministic, hides the number and never equals an email hash', () => {
    const h = phoneHash('+201001234567');
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(phoneHash('+201001234567')).toBe(h);
    expect(phoneHash('+201001234568')).not.toBe(h);
    expect(h).not.toContain('201001234567');
    expect(h).not.toBe(emailHash('+201001234567'));
  });

  it('subjectHash keeps Google and Apple apart and hides the subject', () => {
    const g = subjectHash('google', '1234567890');
    expect(g).toMatch(/^[0-9a-f]{64}$/);
    expect(subjectHash('google', '1234567890')).toBe(g);
    expect(subjectHash('apple', '1234567890')).not.toBe(g);
    expect(g).not.toContain('1234567890');
  });

  it('sha256Hex produces stable 64-char hex', () => {
    expect(sha256Hex('abc')).toMatch(/^[0-9a-f]{64}$/);
  });
});
