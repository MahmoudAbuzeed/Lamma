import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { makePrisma, PrismaMock } from '../../test/kit/mocks';
import { PrismaService } from '../prisma/prisma.service';
import { PUBLIC_STATUSES } from '../quiz/quiz.service';
import { PlaylistService } from './playlist.service';

const createdAt = new Date('2026-11-01T00:00:00Z');

function stored(over: Record<string, unknown> = {}) {
  return {
    id: 'p1',
    authorId: 'owner',
    title: 'Mix',
    description: null,
    isPublic: true,
    itemsCount: 2,
    createdAt,
    author: { id: 'owner', name: 'O', username: 'o', avatarUrl: null },
    items: [
      { order: 0, quizId: 'q2', quiz: { id: 'q2', title: 'B' } },
      { order: 1, quizId: 'q1', quiz: { id: 'q1', title: 'A' } },
    ],
    ...over,
  };
}

async function codeOf(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return {
      type: (e as Error).constructor,
      code: (e.getResponse?.() as { code?: string })?.code,
    };
  }
  throw new Error('expected a rejection');
}

describe('PlaylistService', () => {
  let prisma: PrismaMock;
  let svc: PlaylistService;

  beforeEach(() => {
    prisma = makePrisma();
    svc = new PlaylistService(prisma as unknown as PrismaService);
    prisma.playlist.findUnique.mockImplementation(({ select }: any) =>
      Promise.resolve(select ? { id: 'p1', authorId: 'owner' } : stored()),
    );
    prisma.quizPlay.findMany.mockResolvedValue([]);
  });

  describe('get', () => {
    it('anonymous: public playlist without play progress queries', async () => {
      const r = await svc.get('p1');
      expect(prisma.quizPlay.findMany).not.toHaveBeenCalled();
      expect(r).toEqual({
        id: 'p1',
        title: 'Mix',
        description: null,
        isPublic: true,
        author: { id: 'owner', name: 'O', username: 'o', avatarUrl: null },
        itemsCount: 2,
        createdAt,
        items: [
          { order: 0, quiz: { id: 'q2', title: 'B' }, played: false },
          { order: 1, quiz: { id: 'q1', title: 'A' }, played: false },
        ],
        progress: { played: 0, total: 2 },
      });
    });

    it('signed in: marks the quizzes I finished', async () => {
      prisma.quizPlay.findMany.mockResolvedValue([{ quizId: 'q1' }]);
      const r = await svc.get('p1', 'viewer');
      expect(prisma.quizPlay.findMany).toHaveBeenCalledWith({
        where: {
          userId: 'viewer',
          quizId: { in: ['q2', 'q1'] },
          finished: true,
        },
        distinct: ['quizId'],
        select: { quizId: true },
      });
      expect(r.items.map((i) => i.played)).toEqual([false, true]);
      expect(r.progress).toEqual({ played: 1, total: 2 });
    });

    it('404s an unknown id and hides a private playlist from others', async () => {
      prisma.playlist.findUnique.mockResolvedValue(null);
      expect(await codeOf(svc.get('nope'))).toEqual({
        type: NotFoundException,
        code: 'PLAYLIST_NOT_FOUND',
      });
      prisma.playlist.findUnique.mockResolvedValue(stored({ isPublic: false }));
      expect((await codeOf(svc.get('p1', 'other'))).code).toBe(
        'PLAYLIST_NOT_FOUND',
      );
      expect((await codeOf(svc.get('p1'))).code).toBe('PLAYLIST_NOT_FOUND');
      await expect(svc.get('p1', 'owner')).resolves.toEqual(
        expect.objectContaining({ isPublic: false }),
      );
    });
  });

  describe('create', () => {
    it('defaults to public and stores only public quizzes, deduped, in order', async () => {
      prisma.playlist.create.mockResolvedValue({ id: 'p1' });
      prisma.quiz.findMany.mockResolvedValue([
        { id: 'q1' },
        { id: 'q2' },
        { id: 'q3' },
      ]);
      await svc.create('owner', {
        title: 'Mix',
        quizIds: ['q3', 'q1', 'draft', 'q3', 'q2'],
      });
      expect(prisma.playlist.create).toHaveBeenCalledWith({
        data: {
          authorId: 'owner',
          title: 'Mix',
          description: undefined,
          isPublic: true,
        },
      });
      expect(prisma.quiz.findMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['q3', 'q1', 'draft', 'q3', 'q2'] },
          status: { in: PUBLIC_STATUSES },
        },
        select: { id: true },
      });
      expect(prisma.playlistItem.deleteMany).toHaveBeenCalledWith({
        where: { playlistId: 'p1' },
      });
      expect(prisma.playlistItem.createMany).toHaveBeenCalledWith({
        data: [
          { playlistId: 'p1', quizId: 'q3', order: 0 },
          { playlistId: 'p1', quizId: 'q1', order: 1 },
          { playlistId: 'p1', quizId: 'q2', order: 2 },
        ],
      });
      expect(prisma.playlist.update).toHaveBeenCalledWith({
        where: { id: 'p1' },
        data: { itemsCount: 3 },
      });
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('a playlist without quizzes skips the item write', async () => {
      prisma.playlist.create.mockResolvedValue({ id: 'p1' });
      await svc.create('owner', { title: 'Empty', isPublic: false });
      expect(prisma.playlist.create.mock.calls[0][0].data.isPublic).toBe(false);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it('writes only the fields sent', async () => {
      await svc.update('owner', 'p1', { isPublic: false });
      expect(prisma.playlist.update).toHaveBeenCalledWith({
        where: { id: 'p1' },
        data: { isPublic: false },
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('clears the description with null and replaces items', async () => {
      prisma.quiz.findMany.mockResolvedValue([{ id: 'q1' }]);
      await svc.update('owner', 'p1', {
        title: 'New',
        description: null,
        quizIds: ['q1'],
      });
      expect(prisma.playlist.update.mock.calls[0][0].data).toEqual({
        title: 'New',
        description: null,
      });
      expect(prisma.playlistItem.createMany.mock.calls[0][0].data).toEqual([
        { playlistId: 'p1', quizId: 'q1', order: 0 },
      ]);
    });

    it('an empty quizIds list empties the playlist', async () => {
      prisma.quiz.findMany.mockResolvedValue([]);
      await svc.update('owner', 'p1', { quizIds: [] });
      expect(prisma.playlistItem.createMany.mock.calls[0][0].data).toEqual([]);
      expect(prisma.playlist.update.mock.calls[1][0].data).toEqual({
        itemsCount: 0,
      });
    });

    it('404 for an unknown playlist, 403 for another author', async () => {
      prisma.playlist.findUnique.mockResolvedValue(null);
      expect(await codeOf(svc.update('owner', 'x', {}))).toEqual({
        type: NotFoundException,
        code: 'PLAYLIST_NOT_FOUND',
      });
      prisma.playlist.findUnique.mockResolvedValue({
        id: 'p1',
        authorId: 'owner',
      });
      expect(await codeOf(svc.update('intruder', 'p1', {}))).toEqual({
        type: ForbiddenException,
        code: 'NOT_PLAYLIST_AUTHOR',
      });
      expect(prisma.playlist.update).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('deletes the owner playlist', async () => {
      expect(await svc.remove('owner', 'p1')).toEqual({ removed: true });
      expect(prisma.playlist.delete).toHaveBeenCalledWith({
        where: { id: 'p1' },
      });
    });

    it('refuses another author', async () => {
      expect((await codeOf(svc.remove('intruder', 'p1'))).code).toBe(
        'NOT_PLAYLIST_AUTHOR',
      );
      expect(prisma.playlist.delete).not.toHaveBeenCalled();
    });
  });

  it('mine lists my playlists, private ones included, newest first', async () => {
    prisma.playlist.findMany.mockResolvedValue([{ id: 'p1' }]);
    expect(await svc.mine('owner')).toEqual([{ id: 'p1' }]);
    expect(prisma.playlist.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { authorId: 'owner' },
        orderBy: { updatedAt: 'desc' },
      }),
    );
  });

  describe('list', () => {
    const rows = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ id: `p${i}` }));

    it('public, non-empty playlists with a next cursor when there are more', async () => {
      prisma.playlist.findMany.mockResolvedValue(rows(3));
      const r = await svc.list(undefined, undefined, 2);
      expect(prisma.playlist.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { isPublic: true, itemsCount: { gt: 0 } },
          orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
          take: 3,
        }),
      );
      expect(r).toEqual({ items: rows(2), nextCursor: 'p1' });
    });

    it('last page has no cursor; author filter and cursor are applied', async () => {
      prisma.playlist.findMany.mockResolvedValue(rows(1));
      const r = await svc.list('a1', 'p9');
      const args = prisma.playlist.findMany.mock.calls[0][0];
      expect(args.where).toEqual({
        isPublic: true,
        itemsCount: { gt: 0 },
        authorId: 'a1',
      });
      expect(args.cursor).toEqual({ id: 'p9' });
      expect(args.skip).toBe(1);
      expect(args.take).toBe(21);
      expect(r.nextCursor).toBeNull();
    });
  });
});
