import { OptionalJwtAuthGuard } from './optional-jwt-auth.guard';

describe('OptionalJwtAuthGuard', () => {
  const guard = new OptionalJwtAuthGuard();

  it('returns the user when passport found one', () => {
    const user = { id: 'u1' };
    expect(guard.handleRequest(null, user)).toBe(user);
  });

  it.each([
    ['no token', null, false],
    ['an invalid token', new Error('jwt malformed'), false],
    ['an expired token', new Error('jwt expired'), undefined],
  ])('lets %s through anonymously', (_label, err, user) => {
    expect(guard.handleRequest(err, user)).toBeUndefined();
  });

  describe('marks an expired token on the request', () => {
    const contextOf = (req: object) =>
      ({ switchToHttp: () => ({ getRequest: () => req }) }) as never;
    const expired = { name: 'TokenExpiredError', message: 'jwt expired' };

    it('for a real token past its expiry', () => {
      const req: { tokenExpired?: boolean } = {};
      expect(
        guard.handleRequest(null, false, expired, contextOf(req)),
      ).toBeUndefined();
      expect(req.tokenExpired).toBe(true);
    });

    it.each([
      ['no token', { message: 'No auth token' }],
      ['a forged token', { name: 'JsonWebTokenError' }],
      ['nothing to say', undefined],
    ])('not for %s', (_label, info) => {
      const req: { tokenExpired?: boolean } = {};
      guard.handleRequest(null, false, info, contextOf(req));
      expect(req.tokenExpired).toBeUndefined();
    });

    it('not when a user was found', () => {
      const req: { tokenExpired?: boolean } = {};
      const user = { id: 'u1' };
      expect(guard.handleRequest(null, user, expired, contextOf(req))).toBe(
        user,
      );
      expect(req.tokenExpired).toBeUndefined();
    });
  });
});
