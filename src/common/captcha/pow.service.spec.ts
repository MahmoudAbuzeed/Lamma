import * as crypto from 'crypto';
import { PowService } from './pow.service';

// Minimal client-side solver mirroring the frontend: brute-force the number whose
// SHA-256(salt + n) equals the challenge, then base64-encode the payload.
function solve(challenge: {
  algorithm: string;
  challenge: string;
  salt: string;
  maxnumber: number;
  signature: string;
}): string {
  for (let n = 0; n <= challenge.maxnumber; n++) {
    const h = crypto
      .createHash('sha256')
      .update(challenge.salt + n)
      .digest('hex');
    if (h === challenge.challenge) {
      return Buffer.from(
        JSON.stringify({
          algorithm: challenge.algorithm,
          challenge: challenge.challenge,
          number: n,
          salt: challenge.salt,
          signature: challenge.signature,
        }),
      ).toString('base64');
    }
  }
  throw new Error('unsolvable');
}

describe('PowService', () => {
  const makeService = (opts: { flag: boolean; secret?: string }) => {
    const config = {
      get: (k: string) =>
        k === 'SIGNUP_POW_HMAC_SECRET'
          ? opts.secret
          : k === 'SIGNUP_POW_DIFFICULTY'
            ? 2000 // small so the test solves fast
            : undefined,
    } as any;
    const flags = { isEnabled: () => opts.flag } as any;
    return new PowService(config, flags);
  };

  it('is a no-op (verify → true) when disabled or unconfigured', () => {
    expect(makeService({ flag: false, secret: 'x' }).verify(undefined)).toBe(
      true,
    );
    expect(makeService({ flag: true, secret: '' }).verify(undefined)).toBe(
      true,
    );
    expect(makeService({ flag: true }).createChallenge()).toBeNull();
  });

  it('accepts a correctly solved challenge', () => {
    const svc = makeService({ flag: true, secret: 'test-secret' });
    const challenge = svc.createChallenge();
    expect(challenge).not.toBeNull();
    const solution = solve(challenge!);
    expect(svc.verify(solution)).toBe(true);
  });

  it('rejects a missing solution when active', () => {
    const svc = makeService({ flag: true, secret: 'test-secret' });
    expect(svc.verify(undefined)).toBe(false);
  });

  it('rejects a tampered number (wrong hash)', () => {
    const svc = makeService({ flag: true, secret: 'test-secret' });
    const challenge = svc.createChallenge()!;
    const forged = Buffer.from(
      JSON.stringify({
        algorithm: 'SHA-256',
        challenge: challenge.challenge,
        number: challenge.maxnumber + 999, // not the real solution
        salt: challenge.salt,
        signature: challenge.signature,
      }),
    ).toString('base64');
    expect(svc.verify(forged)).toBe(false);
  });

  it('rejects a forged signature (challenge not issued by us)', () => {
    const svc = makeService({ flag: true, secret: 'test-secret' });
    const fakeSalt = `${'a'.repeat(24)}.${Date.now() + 60000}`;
    const fakeChallenge = crypto
      .createHash('sha256')
      .update(fakeSalt + '0')
      .digest('hex');
    const forged = Buffer.from(
      JSON.stringify({
        algorithm: 'SHA-256',
        challenge: fakeChallenge,
        number: 0,
        salt: fakeSalt,
        signature: 'deadbeef',
      }),
    ).toString('base64');
    expect(svc.verify(forged)).toBe(false);
  });

  // The hash covers `salt + number`, so the same solved challenge can be
  // written with the number's first digit moved onto the end of the salt,
  // where it makes the expiry ten times later.
  it('rejects a solved challenge rewritten to carry a later expiry', () => {
    const svc = makeService({ flag: true, secret: 'test-secret' });
    let payload: {
      algorithm: string;
      challenge: string;
      number: number;
      salt: string;
      signature: string;
    };
    do {
      payload = JSON.parse(
        Buffer.from(solve(svc.createChallenge()!), 'base64').toString('utf8'),
      ) as typeof payload;
    } while (!/^\d[1-9]/.test(String(payload.number)));

    const digits = String(payload.number);
    const rewritten = Buffer.from(
      JSON.stringify({
        ...payload,
        salt: payload.salt + digits[0],
        number: Number(digits.slice(1)),
      }),
    ).toString('base64');
    expect(svc.verify(rewritten)).toBe(false);
  });

  it.each([
    ['a fraction', 0.5],
    ['a negative number', -1],
    ['a number past the safe range', 1e21],
  ])('rejects %s as the solved number', (_what, number) => {
    const svc = makeService({ flag: true, secret: 'test-secret' });
    const challenge = svc.createChallenge()!;
    const forged = Buffer.from(
      JSON.stringify({
        algorithm: 'SHA-256',
        challenge: challenge.challenge,
        number,
        salt: challenge.salt,
        signature: challenge.signature,
      }),
    ).toString('base64');
    expect(svc.verify(forged)).toBe(false);
  });

  describe('challengeId', () => {
    it('names a solved challenge, the same for every copy of its solution', () => {
      const svc = makeService({ flag: true, secret: 'test-secret' });
      const challenge = svc.createChallenge()!;
      const solution = solve(challenge);
      expect(svc.challengeId(solution)).toBe(challenge.signature);
      expect(svc.challengeId(solution)).toBe(svc.challengeId(solution));
    });

    it('is null when proof of work is off, or the solution cannot be read', () => {
      const off = makeService({ flag: false, secret: 'test-secret' });
      const on = makeService({ flag: true, secret: 'test-secret' });
      const solution = solve(on.createChallenge()!);
      expect(off.challengeId(solution)).toBeNull();
      expect(on.challengeId(undefined)).toBeNull();
      expect(on.challengeId('not base64 json')).toBeNull();
      expect(
        on.challengeId(Buffer.from('{"number":1}').toString('base64')),
      ).toBeNull();
    });
  });

  it('rejects an expired challenge', () => {
    const svc = makeService({ flag: true, secret: 'test-secret' });
    const challenge = svc.createChallenge()!;
    // Rewrite the salt's expiry into the past, re-sign so only expiry fails.
    const expiredSalt = `${challenge.salt.split('.')[0]}.${Date.now() - 1000}`;
    const expiredChallenge = crypto
      .createHash('sha256')
      .update(expiredSalt + '0')
      .digest('hex');
    const sig = crypto
      .createHmac('sha256', 'test-secret')
      .update(expiredChallenge)
      .digest('hex');
    const forged = Buffer.from(
      JSON.stringify({
        algorithm: 'SHA-256',
        challenge: expiredChallenge,
        number: 0,
        salt: expiredSalt,
        signature: sig,
      }),
    ).toString('base64');
    expect(svc.verify(forged)).toBe(false);
  });
});
