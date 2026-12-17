import { emailHash, phoneHash, subjectHash } from '../common/utils/hash';
import { identityHashes, isIdentityBanned } from './banned-identity';
import { makePrisma } from '../../test/kit/mocks';

describe('banned identities', () => {
  it('hashes every identity a person can sign up with again', () => {
    expect(
      identityHashes({
        email: 'Bad.Player@gmail.com',
        phone: '+201001234567',
        googleId: 'g-1',
        appleId: 'a-1',
      }),
    ).toEqual([
      { kind: 'EMAIL', hash: emailHash('Bad.Player@gmail.com') },
      { kind: 'PHONE', hash: phoneHash('+201001234567') },
      { kind: 'GOOGLE', hash: subjectHash('google', 'g-1') },
      { kind: 'APPLE', hash: subjectHash('apple', 'a-1') },
    ]);
  });

  it('an alias of a banned Gmail address is the same identity', () => {
    const [a] = identityHashes({ email: 'badplayer@gmail.com' });
    const [b] = identityHashes({ email: 'bad.player+again@googlemail.com' });
    expect(b).toEqual(a);
  });

  it.each([
    'guest+g1@guest.invalid',
    'x@phone.invalid',
    'staff@system.invalid',
  ])('a placeholder address (%s) is no identity', (email) => {
    expect(identityHashes({ email })).toEqual([]);
  });

  it('asks nothing when there is nothing to ask about', async () => {
    const prisma = makePrisma();
    await expect(isIdentityBanned(prisma as any, {})).resolves.toBe(false);
    expect(prisma.bannedIdentity.findFirst).not.toHaveBeenCalled();
  });

  it('finds any one of the identities on the list', async () => {
    const prisma = makePrisma();
    prisma.bannedIdentity.findFirst.mockResolvedValueOnce({ id: 'b1' });
    await expect(
      isIdentityBanned(prisma as any, {
        email: 'a@example.com',
        googleId: 'g-1',
      }),
    ).resolves.toBe(true);
    expect(prisma.bannedIdentity.findFirst.mock.calls[0][0].where).toEqual({
      OR: [
        { kind: 'EMAIL', hash: emailHash('a@example.com') },
        { kind: 'GOOGLE', hash: subjectHash('google', 'g-1') },
      ],
    });
    prisma.bannedIdentity.findFirst.mockResolvedValueOnce(null);
    await expect(
      isIdentityBanned(prisma as any, { email: 'a@example.com' }),
    ).resolves.toBe(false);
  });
});
