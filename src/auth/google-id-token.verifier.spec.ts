import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GoogleIdTokenVerifier } from './google-id-token.verifier';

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
