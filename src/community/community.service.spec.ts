import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { makePrisma } from '../../test/kit/mocks';
import { CommunityService } from './community.service';

function setup() {
  const prisma = makePrisma();
  const gamification = { onComment: jest.fn().mockResolvedValue(undefined) };
  const service = new CommunityService(prisma as any, gamification as any);
  prisma.quiz.findUnique.mockResolvedValue({
    id: 'q1',
    status: 'LAB',
    authorId: 'author',
  });
  return { service, prisma, gamification };
}

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as { getResponse(): { code: string } }).getResponse().code;
  }
  throw new Error('expected a rejection');
};

describe('CommunityService', () => {
  describe('public quiz gate', () => {
    it.each(['DRAFT', 'REVIEW', 'UNLISTED', 'REMOVED'])(
      'a %s quiz is hidden from comments, rating and favorites',
      async (status) => {
        const { service, prisma } = setup();
        prisma.quiz.findUnique.mockResolvedValue({
          id: 'q1',
          status,
          authorId: 'a',
        });
        expect(await code(service.comments('q1'))).toBe('QUIZ_NOT_FOUND');
        expect(await code(service.addComment('u', 'q1', { body: 'x' }))).toBe(
          'QUIZ_NOT_FOUND',
        );
        expect(await code(service.rate('u', 'q1', { stars: 3 }))).toBe(
          'QUIZ_NOT_FOUND',
        );
        expect(await code(service.favorite('u', 'q1'))).toBe('QUIZ_NOT_FOUND');
      },
    );

    it('a missing quiz is a 404', async () => {
      const { service, prisma } = setup();
      prisma.quiz.findUnique.mockResolvedValue(null);
      await expect(service.comments('q1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('comments', () => {
    it('lists live comments oldest first with a cursor', async () => {
      const { service, prisma } = setup();
      prisma.comment.findMany.mockResolvedValue([{ id: 'a' }, { id: 'b' }]);
      const page = await service.comments('q1', 'c0', 1);
      const args = prisma.comment.findMany.mock.calls[0][0];
      expect(args.where).toEqual({ quizId: 'q1', deletedAt: null });
      expect(args.orderBy).toEqual([{ createdAt: 'asc' }, { id: 'asc' }]);
      expect(args).toMatchObject({ take: 2, cursor: { id: 'c0' }, skip: 1 });
      expect(page).toEqual({ items: [{ id: 'a' }], nextCursor: 'a' });
    });

    it('guests cannot comment', async () => {
      const { service, prisma } = setup();
      prisma.user.findUnique.mockResolvedValue({ isGuest: true });
      await expect(
        service.addComment('g', 'q1', { body: 'hi' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(await code(service.addComment('g', 'q1', { body: 'hi' }))).toBe(
        'GUEST_RESTRICTED',
      );
    });

    it('a reply needs a live parent on the same quiz', async () => {
      const { service, prisma } = setup();
      prisma.user.findUnique.mockResolvedValue({ isGuest: false });
      prisma.comment.findFirst.mockResolvedValue(null);
      expect(
        await code(service.addComment('u', 'q1', { body: 'x', parentId: 'p' })),
      ).toBe('COMMENT_NOT_FOUND');
      expect(prisma.comment.findFirst.mock.calls[0][0].where).toEqual({
        id: 'p',
        quizId: 'q1',
        deletedAt: null,
      });
    });

    it('stores a trimmed comment, bumps the counter and awards', async () => {
      const { service, prisma, gamification } = setup();
      prisma.user.findUnique.mockResolvedValue({ isGuest: false });
      prisma.comment.findFirst.mockResolvedValue({ id: 'p' });
      prisma.comment.create.mockResolvedValue({ id: 'c1' });
      const c = await service.addComment('u', 'q1', {
        body: '  hello  ',
        parentId: 'p',
      });
      expect(c).toEqual({ id: 'c1' });
      expect(prisma.comment.create.mock.calls[0][0].data).toEqual({
        quizId: 'q1',
        userId: 'u',
        body: 'hello',
        parentId: 'p',
      });
      expect(prisma.quiz.update).toHaveBeenCalledWith({
        where: { id: 'q1' },
        data: { commentsCount: { increment: 1 } },
      });
      expect(gamification.onComment).toHaveBeenCalledWith('u');
    });

    describe('delete', () => {
      const row = (over: Record<string, unknown> = {}) => ({
        id: 'c1',
        userId: 'writer',
        quizId: 'q1',
        deletedAt: null,
        quiz: { authorId: 'author' },
        ...over,
      });

      it('404s for a missing or already deleted comment', async () => {
        const { service, prisma } = setup();
        prisma.comment.findUnique.mockResolvedValueOnce(null);
        expect(await code(service.deleteComment('u', false, 'c1'))).toBe(
          'COMMENT_NOT_FOUND',
        );
        prisma.comment.findUnique.mockResolvedValueOnce(
          row({ deletedAt: new Date() }),
        );
        expect(await code(service.deleteComment('writer', false, 'c1'))).toBe(
          'COMMENT_NOT_FOUND',
        );
      });

      it('refuses anyone but the writer, the quiz author or an admin', async () => {
        const { service, prisma } = setup();
        prisma.comment.findUnique.mockResolvedValue(row());
        expect(await code(service.deleteComment('other', false, 'c1'))).toBe(
          'NOT_COMMENT_AUTHOR',
        );
        expect(prisma.comment.update).not.toHaveBeenCalled();
      });

      it.each([
        ['writer', false],
        ['author', false],
        ['admin', true],
      ])('%s may delete', async (who, isAdmin) => {
        const { service, prisma } = setup();
        prisma.comment.findUnique.mockResolvedValue(row());
        expect(await service.deleteComment(who, isAdmin, 'c1')).toEqual({
          deleted: true,
        });
        expect(prisma.comment.update).toHaveBeenCalledWith({
          where: { id: 'c1' },
          data: { deletedAt: expect.any(Date) },
        });
        expect(prisma.quiz.update).toHaveBeenCalledWith({
          where: { id: 'q1' },
          data: { commentsCount: { decrement: 1 } },
        });
      });
    });
  });

  describe('rate', () => {
    it('the author cannot rate their own quiz', async () => {
      const { service } = setup();
      expect(await code(service.rate('author', 'q1', { stars: 5 }))).toBe(
        'CANNOT_RATE_OWN_QUIZ',
      );
    });

    it('a first rating adds to the sum and the count', async () => {
      const { service, prisma } = setup();
      prisma.rating.findUnique.mockResolvedValue(null);
      prisma.quiz.findUnique
        .mockResolvedValueOnce({ id: 'q1', status: 'LAB', authorId: 'a' })
        .mockResolvedValueOnce({ ratingSum: 4, ratingCount: 1 });
      expect(await service.rate('u', 'q1', { stars: 4 })).toEqual({
        stars: 4,
        average: 4,
        count: 1,
      });
      expect(prisma.quiz.update.mock.calls[0][0].data).toEqual({
        ratingSum: { increment: 4 },
        ratingCount: { increment: 1 },
      });
      expect(prisma.rating.upsert.mock.calls[0][0]).toMatchObject({
        where: { quizId_userId: { quizId: 'q1', userId: 'u' } },
        update: { stars: 4 },
        create: { quizId: 'q1', userId: 'u', stars: 4 },
      });
    });

    it('a re-rating only moves the sum by the difference', async () => {
      const { service, prisma } = setup();
      prisma.rating.findUnique.mockResolvedValue({ stars: 2 });
      prisma.quiz.findUnique
        .mockResolvedValueOnce({ id: 'q1', status: 'LAB', authorId: 'a' })
        .mockResolvedValueOnce({ ratingSum: 9, ratingCount: 2 });
      expect(await service.rate('u', 'q1', { stars: 5 })).toEqual({
        stars: 5,
        average: 4.5,
        count: 2,
      });
      expect(prisma.quiz.update.mock.calls[0][0].data).toEqual({
        ratingSum: { increment: 3 },
      });
    });

    it('a zero count averages to null', async () => {
      const { service, prisma } = setup();
      prisma.quiz.findUnique
        .mockResolvedValueOnce({ id: 'q1', status: 'LAB', authorId: 'a' })
        .mockResolvedValueOnce({ ratingSum: 0, ratingCount: 0 });
      const r = await service.rate('u', 'q1', { stars: 1 });
      expect(r.average).toBeNull();
      expect(r.count).toBe(0);
    });
  });

  describe('favorites', () => {
    it('favorite is idempotent', async () => {
      const { service, prisma } = setup();
      prisma.favorite.findUnique.mockResolvedValueOnce({ id: 'f' });
      expect(await service.favorite('u', 'q1')).toEqual({ favorited: true });
      expect(prisma.favorite.create).not.toHaveBeenCalled();
      prisma.favorite.findUnique.mockResolvedValueOnce(null);
      expect(await service.favorite('u', 'q1')).toEqual({ favorited: true });
      expect(prisma.favorite.create).toHaveBeenCalledWith({
        data: { quizId: 'q1', userId: 'u' },
      });
      expect(prisma.quiz.update.mock.calls[0][0].data).toEqual({
        favoritesCount: { increment: 1 },
      });
    });

    it('unfavorite is idempotent and does not need a public quiz', async () => {
      const { service, prisma } = setup();
      prisma.favorite.findUnique.mockResolvedValueOnce(null);
      expect(await service.unfavorite('u', 'q1')).toEqual({ favorited: false });
      expect(prisma.favorite.delete).not.toHaveBeenCalled();
      prisma.favorite.findUnique.mockResolvedValueOnce({ id: 'f' });
      expect(await service.unfavorite('u', 'q1')).toEqual({ favorited: false });
      expect(prisma.favorite.delete).toHaveBeenCalled();
      expect(prisma.quiz.update.mock.calls[0][0].data).toEqual({
        favoritesCount: { decrement: 1 },
      });
      expect(prisma.quiz.findUnique).not.toHaveBeenCalled();
    });

    it('myFavorites lists public quizzes only, newest first', async () => {
      const { service, prisma } = setup();
      prisma.favorite.findMany.mockResolvedValue([{ id: 'a' }, { id: 'b' }]);
      const page = await service.myFavorites('u', undefined, 1);
      const args = prisma.favorite.findMany.mock.calls[0][0];
      expect(args.where).toEqual({
        userId: 'u',
        quiz: {
          status: { in: ['LAB', 'CURATOR_PICK', 'EDITOR_PICK', 'FEATURED'] },
        },
      });
      expect(args.orderBy[0]).toEqual({ createdAt: 'desc' });
      expect(page).toEqual({ items: [{ id: 'a' }], nextCursor: 'a' });
    });
  });
});
