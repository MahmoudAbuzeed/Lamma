import { Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  GoogleIdTokenVerifier,
  namedClients,
  refusalReason,
} from './google-id-token.verifier';

const verifyIdToken = jest.fn();

jest.mock('google-auth-library', () => ({
  OAuth2Client: jest.fn().mockImplementation(() => ({
    verifyIdToken: (...args: unknown[]) => verifyIdToken(...args),
  })),
}));

function makeVerifier(env: Record<string, string> = {}) {
  const config = {
    get: (key: string, fallback = '') => env[key] ?? fallback,
  } as unknown as ConfigService;
  return new GoogleIdTokenVerifier(config);
}

describe('GoogleIdTokenVerifier', () => {
  beforeEach(() => verifyIdToken.mockReset());

  it('returns the profile for a valid, verified token', async () => {
    verifyIdToken.mockResolvedValue({
      getPayload: () => ({
        sub: 'google-sub-123',
        email: 'omar@example.com',
        email_verified: true,
        name: 'Omar',
      }),
    });
    const verifier = makeVerifier({ GOOGLE_CLIENT_ID: 'web-id' });
    await expect(verifier.verify('x'.repeat(30))).resolves.toEqual({
      email: 'omar@example.com',
      name: 'Omar',
      googleId: 'google-sub-123',
    });
    expect(verifyIdToken).toHaveBeenCalledWith({
      idToken: 'x'.repeat(30),
      audience: ['web-id'],
    });
  });

  it('passes all configured platform client ids as audience', async () => {
    verifyIdToken.mockResolvedValue({
      getPayload: () => ({
        sub: 's',
        email: 'a@b.c',
        email_verified: true,
      }),
    });
    const verifier = makeVerifier({
      GOOGLE_CLIENT_ID: 'web-id',
      GOOGLE_IOS_CLIENT_ID: 'ios-id',
      GOOGLE_ANDROID_CLIENT_ID: 'android-id',
    });
    await verifier.verify('token');
    expect(verifyIdToken.mock.calls[0][0].audience).toEqual([
      'web-id',
      'ios-id',
      'android-id',
    ]);
  });

  it('rejects when the Google library throws (bad audience/signature)', async () => {
    verifyIdToken.mockRejectedValue(new Error('Wrong recipient'));
    const verifier = makeVerifier({ GOOGLE_CLIENT_ID: 'web-id' });
    await expect(verifier.verify('bad')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  describe('a refused token in the log', () => {
    const tokenOf = (claims: unknown) =>
      `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
    let warn: jest.SpyInstance;

    beforeEach(() => {
      warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    });
    afterEach(() => warn.mockRestore());

    it('says why and which clients the token names', async () => {
      verifyIdToken.mockRejectedValue(
        new Error('Wrong recipient, payload audience != requiredAudience'),
      );
      const token = tokenOf({
        aud: '1-other.apps.googleusercontent.com',
        azp: '1-android.apps.googleusercontent.com',
        email: 'omar@example.com',
      });
      await expect(
        makeVerifier({ GOOGLE_CLIENT_ID: 'web-id' }).verify(token),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(warn).toHaveBeenCalledWith(
        'Google ID token refused: Wrong recipient, payload audience != requiredAudience (aud 1-other.apps.googleusercontent.com, azp 1-android.apps.googleusercontent.com)',
      );
    });

    it('never carries the token or its claims', async () => {
      const token = tokenOf({ aud: 'a b\nc', email: 'omar@example.com' });
      for (const message of [
        `Invalid token signature: ${token}`,
        'Token used too late, 200 > 100: {"email":"omar@example.com"}',
        `Wrong number of segments in token: ${token}`,
      ]) {
        verifyIdToken.mockRejectedValue(new Error(message));
        await expect(
          makeVerifier({ GOOGLE_CLIENT_ID: 'web-id' }).verify(token),
        ).rejects.toBeInstanceOf(UnauthorizedException);
      }
      const lines = warn.mock.calls.map(([line]) => String(line));
      expect(lines).toEqual([
        'Google ID token refused: Invalid token signature (aud -, azp -)',
        'Google ID token refused: Token used too late, 200 > 100 (aud -, azp -)',
        'Google ID token refused: Wrong number of segments in token (aud -, azp -)',
      ]);
      expect(lines.join()).not.toContain(token);
      expect(lines.join()).not.toContain('omar@example.com');
    });

    it('reads what it can of a token that is not one', () => {
      expect(namedClients('not-a-token')).toEqual({});
      expect(
        namedClients(`h.${Buffer.from('null').toString('base64url')}.s`),
      ).toEqual({});
      expect(namedClients(tokenOf({ aud: ['a'], azp: 7 }))).toEqual({
        aud: undefined,
        azp: undefined,
      });
      expect(refusalReason('boom')).toBe('unknown');
      expect(
        refusalReason(
          new Error(
            'Invalid issuer, expected one of [https://accounts.google.com], but got x',
          ),
        ),
      ).toBe('Invalid issuer, expected one of');
    });
  });

  it('rejects unverified emails', async () => {
    verifyIdToken.mockResolvedValue({
      getPayload: () => ({
        sub: 's',
        email: 'a@b.c',
        email_verified: false,
      }),
    });
    const verifier = makeVerifier({ GOOGLE_CLIENT_ID: 'web-id' });
    await expect(verifier.verify('t')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects when no client ids are configured', async () => {
    const verifier = makeVerifier({});
    await expect(verifier.verify('t')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(verifyIdToken).not.toHaveBeenCalled();
  });
});
