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
});
