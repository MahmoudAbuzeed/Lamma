import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { SocialService } from './social.service';
import {
  makeConfig,
  makePrisma,
  makeRealtime,
  PrismaMock,
} from '../../test/kit/mocks';

const ME = 'me';
const THEM = 'them';
const user = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: `name-${id}`,
  username: id,
  avatarUrl: null,
  country: null,
  xp: 0,
  isGuest: false,
  ...over,
});

function friendInvite(over: Record<string, unknown> = {}) {
  return {
    id: 'inv-1',
    kind: 'FRIEND',
    code: 'ABCDEFGH',
    roomId: null,
    fromUserId: THEM,
    toUserId: null,
    expiresAt: new Date(Date.now() + 3600_000),
    consumedAt: null,
    uses: 0,
    maxUses: 100,
    ...over,
  };
}

describe('SocialService', () => {
  let prisma: PrismaMock;
  let realtime: ReturnType<typeof makeRealtime>;
  let push: { send: jest.Mock };
  let svc: SocialService;

  beforeEach(() => {
    prisma = makePrisma();
    realtime = makeRealtime();
    push = { send: jest.fn().mockResolvedValue('skipped') };
    svc = new SocialService(
      prisma as never,
      realtime as never,
      push as never,
      makeConfig({ APP_LINK_BASE: 'https://lamma.test/' }) as never,
    );
  });

  describe('request', () => {
    beforeEach(() => {
      prisma.user.findUnique.mockImplementation(({ where }: any) => {
        if (where.id === ME || where.username === ME)
          return Promise.resolve(user(ME));
        if (where.id === THEM || where.username === THEM)
          return Promise.resolve(user(THEM));
        return Promise.resolve(null);
      });
      prisma.friendship.findFirst.mockResolvedValue(null);
    });

    it('is 404 for an unknown user or an empty reference', async () => {
      await expect(svc.request(ME, { userId: 'ghost' })).rejects.toMatchObject({
        response: { code: 'USER_NOT_FOUND' },
      });
      await expect(svc.request(ME, {})).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('refuses a request to yourself', async () => {
      await expect(svc.request(ME, { userId: ME })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('refuses guests', async () => {
      prisma.user.findUnique.mockImplementation(({ where }: any) =>
        Promise.resolve(
          where.id === ME ? user(ME, { isGuest: true }) : user(THEM),
        ),
      );
      await expect(svc.request(ME, { userId: THEM })).rejects.toMatchObject({
        response: { code: 'GUEST_RESTRICTED' },
      });
    });

    it('creates a pending request, notifies and pushes', async () => {
      const res = await svc.request(ME, { username: THEM });
      expect(res).toMatchObject({ status: 'PENDING', friend: { id: THEM } });
      expect(prisma.friendship.create).toHaveBeenCalledWith({
        data: { requesterId: ME, addresseeId: THEM },
      });
      expect(realtime.events('social:friend_request')[0]).toMatchObject({
        to: `user:${THEM}`,
        payload: { from: { id: ME, name: `name-${ME}` } },
      });
      expect(push.send).toHaveBeenCalledWith(
        THEM,
        expect.objectContaining({ kind: 'friend_request' }),
      );
    });

    it('is 403 when either side blocked the other', async () => {
      prisma.friendship.findFirst.mockResolvedValue({
        id: 'f',
        status: 'BLOCKED',
        requesterId: THEM,
        addresseeId: ME,
      });
      await expect(svc.request(ME, { userId: THEM })).rejects.toMatchObject({
        response: { code: 'USER_BLOCKED' },
      });
    });

    it('is idempotent for existing friends and pending requests', async () => {
      prisma.friendship.findFirst.mockResolvedValue({
        id: 'f',
        status: 'ACCEPTED',
        requesterId: ME,
        addresseeId: THEM,
      });
      expect((await svc.request(ME, { userId: THEM })).status).toBe('ACCEPTED');
      prisma.friendship.findFirst.mockResolvedValue({
        id: 'f',
        status: 'PENDING',
        requesterId: ME,
        addresseeId: THEM,
      });
      expect((await svc.request(ME, { userId: THEM })).status).toBe('PENDING');
      expect(prisma.friendship.create).not.toHaveBeenCalled();
    });

    it('accepts a pending reverse request instead of duplicating it', async () => {
      prisma.friendship.findFirst.mockResolvedValue({
        id: 'f',
        status: 'PENDING',
        requesterId: THEM,
        addresseeId: ME,
      });
      prisma.friendship.findUnique.mockResolvedValue({
        id: 'f',
        status: 'PENDING',
        requesterId: THEM,
        addresseeId: ME,
        requester: user(THEM),
        addressee: user(ME),
      });
      const res = await svc.request(ME, { userId: THEM });
      expect(res).toMatchObject({ status: 'ACCEPTED', friend: { id: THEM } });
      expect(prisma.friendship.update.mock.calls[0][0].data.status).toBe(
        'ACCEPTED',
      );
    });
  });

  describe('accept and decline', () => {
    const pending = (over: Record<string, unknown> = {}) => ({
      id: 'f',
      status: 'PENDING',
      requesterId: THEM,
      addresseeId: ME,
      requester: user(THEM),
      addressee: user(ME),
      ...over,
    });

    it('accept is 404 unless you are the addressee', async () => {
      prisma.friendship.findUnique.mockResolvedValue(null);
      await expect(svc.accept(ME, 'f')).rejects.toMatchObject({
        response: { code: 'FRIEND_REQUEST_NOT_FOUND' },
      });
      prisma.friendship.findUnique.mockResolvedValue(
        pending({ addresseeId: 'other' }),
      );
      await expect(svc.accept(ME, 'f')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('accept marks it accepted and tells the requester', async () => {
      prisma.friendship.findUnique.mockResolvedValue(pending());
      await expect(svc.accept(ME, 'f')).resolves.toMatchObject({
        status: 'ACCEPTED',
        friend: { id: THEM },
      });
      expect(prisma.friendship.update.mock.calls[0][0]).toMatchObject({
        where: { id: 'f' },
        data: { status: 'ACCEPTED', acceptedAt: expect.any(Date) },
      });
      expect(realtime.events('social:friend_accepted')[0]).toMatchObject({
        to: `user:${THEM}`,
        payload: { friend: { id: ME } },
      });
      expect(push.send).toHaveBeenCalledWith(
        THEM,
        expect.objectContaining({ kind: 'friend_accepted' }),
      );
    });

    it('accept is idempotent', async () => {
      prisma.friendship.findUnique.mockResolvedValue(
        pending({ status: 'ACCEPTED' }),
      );
      await expect(svc.accept(ME, 'f')).resolves.toMatchObject({
        status: 'ACCEPTED',
      });
      expect(prisma.friendship.update).not.toHaveBeenCalled();
    });

    it('decline deletes the request, only for the addressee', async () => {
      prisma.friendship.findUnique.mockResolvedValue(
        pending({ addresseeId: 'other' }),
      );
      await expect(svc.decline(ME, 'f')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      prisma.friendship.findUnique.mockResolvedValue(pending());
      await expect(svc.decline(ME, 'f')).resolves.toEqual({ declined: true });
      expect(prisma.friendship.delete).toHaveBeenCalledWith({
        where: { id: 'f' },
      });
    });
  });

  describe('remove, block and unblock', () => {
    it('remove deletes an accepted friendship in either direction', async () => {
      await expect(svc.remove(ME, THEM)).resolves.toEqual({ removed: true });
      expect(prisma.friendship.deleteMany.mock.calls[0][0].where).toEqual({
        status: 'ACCEPTED',
        OR: [
          { requesterId: ME, addresseeId: THEM },
          { requesterId: THEM, addresseeId: ME },
        ],
      });
    });

    it('block replaces any relation with a BLOCKED row from the blocker', async () => {
      await expect(svc.block(ME, THEM)).resolves.toEqual({ blocked: true });
      expect(
        prisma.friendship.deleteMany.mock.calls[0][0].where.OR,
      ).toHaveLength(2);
      expect(prisma.friendship.create).toHaveBeenCalledWith({
        data: { requesterId: ME, addresseeId: THEM, status: 'BLOCKED' },
      });
    });

    it('refuses to block yourself', async () => {
      await expect(svc.block(ME, ME)).rejects.toMatchObject({
        response: { code: 'BAD_REQUEST' },
      });
      expect(prisma.friendship.create).not.toHaveBeenCalled();
    });

    it('blocked lists only the people you blocked', async () => {
      prisma.friendship.findMany.mockResolvedValue([
        { addressee: { id: THEM, name: 'Them' } },
      ]);
      await expect(svc.blocked(ME)).resolves.toEqual([
        { id: THEM, name: 'Them' },
      ]);
      expect(prisma.friendship.findMany.mock.calls[0][0].where).toEqual({
        requesterId: ME,
        status: 'BLOCKED',
      });
    });

    it('unblock only removes your own block', async () => {
      await expect(svc.unblock(ME, THEM)).resolves.toEqual({ blocked: false });
      expect(prisma.friendship.deleteMany.mock.calls[0][0].where).toEqual({
        requesterId: ME,
        addresseeId: THEM,
        status: 'BLOCKED',
      });
    });
  });

  describe('lists', () => {
    it('friends maps to the other side and sorts online first', async () => {
      prisma.friendship.findMany.mockResolvedValue([
        {
          requesterId: ME,
          addresseeId: 'a',
          requester: user(ME),
          addressee: user('a'),
        },
        {
          requesterId: 'b',
          addresseeId: ME,
          requester: user('b'),
          addressee: user(ME),
        },
      ]);
      realtime.presenceOf.mockResolvedValue({
        a: { status: 'offline', at: 0 },
        b: { status: 'online', at: 1 },
      });
      const list = await svc.friends(ME);
      expect(list.map((f) => [f.id, f.presence.status])).toEqual([
        ['b', 'online'],
        ['a', 'offline'],
      ]);
      expect(realtime.presenceOf).toHaveBeenCalledWith(['a', 'b']);
    });

    it('friends filters the other side by name or @username with q', async () => {
      prisma.friendship.findMany.mockResolvedValue([]);
      realtime.presenceOf.mockResolvedValue({});
      expect(await svc.friends(ME, ' @Zai ')).toEqual([]);
      const match = {
        OR: [
          { username: { startsWith: 'zai' } },
          { name: { contains: 'zai', mode: 'insensitive' } },
        ],
      };
      expect(prisma.friendship.findMany.mock.calls[0][0].where).toEqual({
        status: 'ACCEPTED',
        OR: [
          { requesterId: ME, addressee: match },
          { addresseeId: ME, requester: match },
        ],
      });
      await svc.friends(ME, '   ');
      expect(prisma.friendship.findMany.mock.calls[1][0].where.OR).toEqual([
        { requesterId: ME },
        { addresseeId: ME },
      ]);
    });

    it('requests splits incoming and outgoing', async () => {
      const at = new Date();
      prisma.friendship.findMany
        .mockResolvedValueOnce([
          { id: 'in', requester: user('a'), createdAt: at },
        ])
        .mockResolvedValueOnce([
          { id: 'out', addressee: user('b'), createdAt: at },
        ]);
      expect(await svc.requests(ME)).toEqual({
        incoming: [{ id: 'in', from: user('a'), createdAt: at }],
        outgoing: [{ id: 'out', to: user('b'), createdAt: at }],
      });
    });

    it('search ignores short terms and strips a leading @', async () => {
      await expect(svc.search(ME, ' a ')).resolves.toEqual([]);
      expect(prisma.user.findMany).not.toHaveBeenCalled();
      await svc.search(ME, '@Mona');
      const where = prisma.user.findMany.mock.calls[0][0].where;
      expect(where).toMatchObject({ isGuest: false, id: { not: ME } });
      expect(where.OR[0]).toEqual({ username: { startsWith: 'mona' } });
    });

    it('presence caps the lookup at 100 ids', async () => {
      const ids = Array.from({ length: 150 }, (_, i) => `u${i}`);
      await svc.presence(ids);
      expect(realtime.presenceOf.mock.calls[0][0]).toHaveLength(100);
    });
  });

  describe('invite links', () => {
    it('inviteLink creates a 7-day friend invite and share links', async () => {
      prisma.invite.create.mockImplementation(({ data }: any) =>
        Promise.resolve(data),
      );
      const link = await svc.inviteLink(ME);
      expect(link.code).toMatch(/^[A-Z0-9]+$/);
      expect(link.link).toBe(`https://lamma.test/f/${link.code}`);
      expect(link.whatsapp).toBe(
        `https://wa.me/?text=${encodeURIComponent(link.link)}`,
      );
      const data = prisma.invite.create.mock.calls[0][0].data;
      expect(data).toMatchObject({
        kind: 'FRIEND',
        fromUserId: ME,
        maxUses: 100,
      });
      expect(data.expiresAt.getTime() - Date.now()).toBeGreaterThan(
        6.9 * 24 * 3600_000,
      );
    });

    describe('acceptInviteLink', () => {
      // Evaluates the UPDATE's WHERE against the stored row, as Postgres would.
      const stored = (row: ReturnType<typeof friendInvite> | null) => {
        prisma.invite.findUnique.mockResolvedValue(row);
        prisma.invite.updateMany.mockImplementation(({ where }: any) =>
          Promise.resolve({
            count:
              row &&
              row.id === where.id &&
              row.expiresAt > where.expiresAt.gt &&
              row.uses < where.uses.lt
                ? 1
                : 0,
          }),
        );
      };

      beforeEach(() => {
        prisma.friendship.findFirst.mockResolvedValue(null);
        prisma.user.findUnique.mockImplementation(({ where }: any) =>
          Promise.resolve(user(where.id)),
        );
      });

      it('befriends the inviter and notifies them', async () => {
        stored(friendInvite());
        const res = await svc.acceptInviteLink(ME, 'abcdefgh');
        expect(res).toEqual({ status: 'ACCEPTED', friend: user(THEM) });
        expect(prisma.invite.findUnique.mock.calls[0][0].where).toEqual({
          code: 'ABCDEFGH',
        });
        const consume = prisma.invite.updateMany.mock.calls[0][0];
        expect(consume.where).toMatchObject({
          id: 'inv-1',
          uses: { lt: 100 },
          expiresAt: { gt: expect.any(Date) },
        });
        expect(consume.data).toMatchObject({ uses: { increment: 1 } });
        expect(prisma.invite.update).not.toHaveBeenCalled();
        expect(realtime.events('social:friend_accepted')[0]).toMatchObject({
          to: `user:${THEM}`,
          payload: { friend: { id: ME } },
        });
        expect(push.send).toHaveBeenCalledWith(
          THEM,
          expect.objectContaining({ kind: 'friend_joined_app' }),
        );
      });

      it('creates the friendship idempotently so a double accept cannot collide', async () => {
        stored(friendInvite());
        await svc.acceptInviteLink(ME, 'ABCDEFGH');
        expect(prisma.friendship.create).not.toHaveBeenCalled();
        expect(prisma.friendship.upsert.mock.calls[0][0]).toMatchObject({
          where: {
            requesterId_addresseeId: { requesterId: THEM, addresseeId: ME },
          },
          create: {
            requesterId: THEM,
            addresseeId: ME,
            status: 'ACCEPTED',
          },
          update: { status: 'ACCEPTED' },
        });
      });

      it('upgrades an existing pending request in either direction', async () => {
        stored(friendInvite());
        prisma.friendship.findFirst.mockResolvedValue({
          id: 'f',
          status: 'PENDING',
          requesterId: ME,
          addresseeId: THEM,
        });
        await svc.acceptInviteLink(ME, 'ABCDEFGH');
        expect(prisma.friendship.update.mock.calls[0][0]).toMatchObject({
          where: { id: 'f' },
          data: { status: 'ACCEPTED' },
        });
      });

      it.each([
        ['unknown', null],
        ['a room invite', friendInvite({ kind: 'ROOM' })],
        ['expired', friendInvite({ expiresAt: new Date(Date.now() - 1000) })],
        ['used up', friendInvite({ uses: 100 })],
      ])('is INVITE_EXPIRED for %s', async (_label, row) => {
        stored(row);
        await expect(svc.acceptInviteLink(ME, 'X')).rejects.toMatchObject({
          response: { code: 'INVITE_EXPIRED' },
        });
        expect(prisma.friendship.create).not.toHaveBeenCalled();
        expect(prisma.friendship.upsert).not.toHaveBeenCalled();
      });

      it('refuses your own link', async () => {
        stored(friendInvite({ fromUserId: ME }));
        await expect(
          svc.acceptInviteLink(ME, 'ABCDEFGH'),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(prisma.invite.updateMany).not.toHaveBeenCalled();
      });

      it('refuses an invite addressed to someone else', async () => {
        stored(friendInvite({ toUserId: 'someone-else' }));
        await expect(
          svc.acceptInviteLink(ME, 'ABCDEFGH'),
        ).rejects.toMatchObject({ response: { code: 'INVITE_EXPIRED' } });
        expect(prisma.invite.updateMany).not.toHaveBeenCalled();
        expect(prisma.invite.update).not.toHaveBeenCalled();
      });

      it('accepts an invite addressed to you', async () => {
        stored(friendInvite({ toUserId: ME }));
        await expect(
          svc.acceptInviteLink(ME, 'ABCDEFGH'),
        ).resolves.toMatchObject({ status: 'ACCEPTED' });
      });

      it('refuses when a concurrent accept took the last use', async () => {
        prisma.invite.findUnique.mockResolvedValue(
          friendInvite({ uses: 0, maxUses: 1 }),
        );
        prisma.invite.updateMany.mockResolvedValue({ count: 0 });
        await expect(
          svc.acceptInviteLink(ME, 'ABCDEFGH'),
        ).rejects.toMatchObject({ response: { code: 'INVITE_EXPIRED' } });
        expect(prisma.friendship.upsert).not.toHaveBeenCalled();
        expect(prisma.friendship.create).not.toHaveBeenCalled();
      });

      it('is 403 for a blocked pair without using up the invite', async () => {
        stored(friendInvite());
        prisma.friendship.findFirst.mockResolvedValue({
          id: 'f',
          status: 'BLOCKED',
          requesterId: THEM,
          addresseeId: ME,
        });
        await expect(
          svc.acceptInviteLink(ME, 'ABCDEFGH'),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(prisma.invite.updateMany).not.toHaveBeenCalled();
        expect(prisma.invite.update).not.toHaveBeenCalled();
      });
    });
  });
});
