import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  makeAudit,
  makeFlags,
  makePrisma,
  makeQueue,
} from '../../test/kit/mocks';
import { PackService } from './pack.service';
import { PACK_MAX_ITEMS } from './pack.constants';

const THEME = {
  subcategoryId: 's1',
  categoryId: 'c1',
  slug: 'egyptian-league',
  categorySlug: 'sports',
  nameAr: 'الدوري',
  nameEn: 'Egyptian League',
  kind: 'affinity',
  available: 4,
  accuracy: 0.5,
};

function quiz(id: string, over: Record<string, unknown> = {}) {
  return { id, title: id, status: 'LAB', author: { username: 'x' }, ...over };
}

function packRow(over: Record<string, unknown> = {}) {
  return {
    id: 'p1',
    userId: 'u1',
    status: 'READY',
    generator: 'RULES',
    lang: 'ar-EG',
    title: 'الدوري',
    description: null,
    category: { id: 'c1' },
    subcategory: { id: 's1' },
    items: [],
    reaction: null,
    degradedReason: null,
    failReason: null,
    expiresAt: new Date(),
    createdAt: new Date(),
    generatedQuizId: null,
    usage: null,
    ...over,
  };
}

function setup(
  opts: {
    flag?: boolean;
    user?: Record<string, unknown> | null;
    aiAvailable?: boolean;
    quota?: boolean;
    inflight?: boolean;
    prep?: unknown;
  } = {},
) {
  const prisma = makePrisma();
  const flags = makeFlags({ ai_packs: opts.flag ?? true });
  const ai = { isAvailable: jest.fn(() => opts.aiAvailable ?? true) };
  const queues = makeQueue();
  const audit = makeAudit();
  const curation = { report: jest.fn().mockResolvedValue({ id: 'r1' }) };
  const limits = {
    ttlDays: 7,
    acquireInflight: jest.fn().mockResolvedValue(opts.inflight ?? true),
    releaseInflight: jest.fn().mockResolvedValue(undefined),
    reserveUserQuota: jest.fn().mockResolvedValue(opts.quota ?? true),
    refundUserQuota: jest.fn().mockResolvedValue(undefined),
  };
  const generator = {
    prepare: jest
      .fn()
      .mockResolvedValue(
        opts.prep === undefined
          ? { theme: THEME, candidates: [THEME], picks: [] }
          : opts.prep,
      ),
  };
  prisma.user.findUnique.mockResolvedValue(
    opts.user === undefined
      ? { isGuest: false, isAdmin: false, trustLevel: 0, locale: 'ar-EG' }
      : opts.user,
  );
  prisma.aiPack.findFirst.mockResolvedValue(null);
  prisma.aiPack.count.mockResolvedValue(0);
  prisma.aiPack.create.mockImplementation(({ data }: any) =>
    Promise.resolve(
      packRow({
        ...data,
        id: 'p1',
        items: (data.items?.create ?? []).map((i: any) => ({
          ...i,
          playedAt: null,
          reaction: null,
          quiz: quiz(i.quizId),
        })),
      }),
    ),
  );
  prisma.withAdvisoryLock = jest.fn(
    (_ns: number, _k: number, fn: () => Promise<void>) => fn(),
  );
  const service = new PackService(
    prisma as any,
    flags as any,
    ai as any,
    queues as any,
    audit as any,
    curation as any,
    limits as any,
    generator as any,
  );
  return {
    service,
    prisma,
    flags,
    ai,
    queues,
    audit,
    curation,
    limits,
    generator,
  };
}

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as { getResponse(): { code: string } }).getResponse().code;
  }
  throw new Error('expected a rejection');
};

describe('PackService.request', () => {
  it('is refused while the flag is not explicitly on', async () => {
    const h = setup({ flag: false });
    await expect(h.service.request('u1', {})).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(await code(h.service.request('u1', {}))).toBe('AI_PACKS_OFF');
    expect(h.prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('refuses an unknown user', async () => {
    const h = setup({ user: null });
    expect(await code(h.service.request('u1', {}))).toBe('FORBIDDEN');
  });

  it('refuses an unknown category', async () => {
    const h = setup();
    h.prisma.category.findUnique.mockResolvedValue(null);
    await expect(
      h.service.request('u1', { categoryId: 'c-x' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(await code(h.service.request('u1', { categoryId: 'c-x' }))).toBe(
      'CATEGORY_NOT_FOUND',
    );
  });

  it('refuses while another pack is pending', async () => {
    const h = setup();
    h.prisma.aiPack.findFirst.mockResolvedValue({ id: 'p0' });
    await expect(h.service.request('u1', {})).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(h.limits.acquireInflight).not.toHaveBeenCalled();
  });

  it('refuses while the in-flight lock is held', async () => {
    const h = setup({ inflight: false });
    expect(await code(h.service.request('u1', {}))).toBe('AI_PACK_PENDING');
    expect(h.generator.prepare).not.toHaveBeenCalled();
  });

  it.each([
    ['guest', { user: { isGuest: true, locale: 'en' } }],
    ['ai_unavailable', { aiAvailable: false }],
    ['quota', { quota: false }],
  ])(
    'builds a READY rules pack when degraded (%s)',
    async (reason, opts: any) => {
      const h = setup({
        ...opts,
        prep: {
          theme: THEME,
          candidates: [THEME],
          picks: [
            { quizId: 'q1', source: 'CATALOGUE' },
            { quizId: 'q2', source: 'SHELF' },
          ],
        },
      });
      const view = await h.service.request('u1', {});
      expect(view.status).toBe('READY');
      expect(view.generator).toBe('RULES');
      expect(view.degradedReason).toBe(reason);
      expect(view.items.map((i) => [i.order, i.source])).toEqual([
        [0, 'CATALOGUE'],
        [1, 'SHELF'],
      ]);
      expect(view.progress).toEqual({ played: 0, total: 2 });
      expect(h.generator.prepare.mock.calls[0][4]).toBe(PACK_MAX_ITEMS);
      expect(h.queues.add).not.toHaveBeenCalled();
      expect(h.limits.refundUserQuota).not.toHaveBeenCalled();
      expect(h.audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'ai.pack_generated' }),
      );
      expect(h.limits.releaseInflight).toHaveBeenCalledWith('u1');
    },
  );

  it('uses the request lang over the user locale and the theme title', async () => {
    const h = setup({ aiAvailable: false });
    await h.service.request('u1', { lang: 'en' });
    const data = h.prisma.aiPack.create.mock.calls[0][0].data;
    expect(data.lang).toBe('en');
    expect(data.title).toBe('Egyptian League');
    expect(data.categoryId).toBe('c1');
    expect(data.subcategoryId).toBe('s1');
  });

  it('records a FAILED pack and refunds the reserved quota when nothing fits', async () => {
    const h = setup({ prep: null });
    const view = await h.service.request('u1', { lang: 'en' });
    expect(view.status).toBe('FAILED');
    expect(view.failReason).toBe('no_content');
    expect(view.title).toBe('Lamma pack');
    expect(h.limits.refundUserQuota).toHaveBeenCalledWith(
      'u1',
      expect.any(Date),
    );
  });

  it('does not refund when the failed pack was a rules pack', async () => {
    const h = setup({ prep: null, aiAvailable: false });
    const view = await h.service.request('u1', {});
    expect(view.title).toBe('باقة لمّة');
    expect(h.limits.refundUserQuota).not.toHaveBeenCalled();
  });

  it('creates a PENDING AI pack, queues the build and keeps the lock', async () => {
    const h = setup();
    h.prisma.aiPack.count.mockResolvedValue(1);
    const view = await h.service.request('u1', {});
    expect(view.status).toBe('PENDING');
    expect(view.generator).toBe('AI');
    expect(view.items).toEqual([]);
    expect(h.generator.prepare.mock.calls[0][4]).toBeUndefined();
    expect(h.queues.add).toHaveBeenCalledWith(
      'ai-pack',
      'generate',
      { packId: 'p1' },
      { jobId: 'pack-p1', attempts: 1 },
    );
    expect(h.queues.add.mock.calls[0][3]?.jobId).not.toContain(':');
    expect(h.limits.releaseInflight).not.toHaveBeenCalled();
  });

  it('fails the pack and refunds when the queue is down', async () => {
    const h = setup();
    h.queues.add.mockRejectedValueOnce(new Error('redis down'));
    await expect(h.service.request('u1', {})).rejects.toThrow('redis down');
    expect(h.prisma.aiPack.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { status: 'FAILED', failReason: 'enqueue_failed' },
    });
    expect(h.limits.refundUserQuota).toHaveBeenCalled();
    expect(h.limits.releaseInflight).toHaveBeenCalledWith('u1');
  });
});

describe('PackService reads', () => {
  it('get hides packs of other users', async () => {
    const h = setup();
    h.prisma.aiPack.findUnique.mockResolvedValue(packRow({ userId: 'u2' }));
    await expect(h.service.get('u1', 'p1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    h.prisma.aiPack.findUnique.mockResolvedValue(null);
    expect(await code(h.service.get('u1', 'p1'))).toBe('PACK_NOT_FOUND');
  });

  it('the view drops removed quizzes and counts played items', async () => {
    const h = setup();
    h.prisma.aiPack.findUnique.mockResolvedValue(
      packRow({
        items: [
          {
            order: 0,
            source: 'GENERATED',
            playedAt: new Date(),
            reaction: 'down',
            quiz: quiz('a'),
          },
          {
            order: 1,
            source: 'CATALOGUE',
            playedAt: null,
            reaction: null,
            quiz: quiz('b', { status: 'REMOVED' }),
          },
          {
            order: 2,
            source: 'SHELF',
            playedAt: null,
            reaction: null,
            quiz: quiz('c'),
          },
        ],
      }),
    );
    const view = await h.service.get('u1', 'p1');
    expect(view.items.map((i) => i.quiz.id)).toEqual(['a', 'c']);
    expect(view.items[0]).toMatchObject({ played: true, reaction: 'down' });
    expect(view.progress).toEqual({ played: 1, total: 2 });
    expect(view.theme).toEqual({
      category: { id: 'c1' },
      subcategory: { id: 's1' },
    });
  });

  it('mine pages with a cursor', async () => {
    const h = setup();
    h.prisma.aiPack.findMany.mockResolvedValue([
      packRow({ id: 'a' }),
      packRow({ id: 'b' }),
      packRow({ id: 'c' }),
    ]);
    const page = await h.service.mine('u1', 'z', 2);
    expect(page.items.map((p) => p.id)).toEqual(['a', 'b']);
    expect(page.nextCursor).toBe('b');
    const args = h.prisma.aiPack.findMany.mock.calls[0][0];
    expect(args).toMatchObject({
      where: { userId: 'u1' },
      take: 3,
      cursor: { id: 'z' },
      skip: 1,
    });
    h.prisma.aiPack.findMany.mockResolvedValue([packRow()]);
    expect((await h.service.mine('u1')).nextCursor).toBeNull();
  });
});

describe('PackService.feedback', () => {
  const pack = { id: 'p1', userId: 'u1', items: [{ quizId: 'q1' }] };

  it('404s for a stranger', async () => {
    const h = setup();
    h.prisma.aiPack.findUnique.mockResolvedValue({ ...pack, userId: 'u2' });
    expect(await code(h.service.feedback('u1', 'p1', { reaction: 'up' }))).toBe(
      'PACK_NOT_FOUND',
    );
  });

  it('stores a pack-level reaction without a quiz', async () => {
    const h = setup();
    h.prisma.aiPack.findUnique.mockResolvedValue(pack);
    expect(await h.service.feedback('u1', 'p1', { reaction: 'up' })).toEqual({
      ok: true,
      reported: false,
    });
    expect(h.prisma.aiPack.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { reaction: 'up' },
    });
  });

  it('refuses a quiz that is not in the pack', async () => {
    const h = setup();
    h.prisma.aiPack.findUnique.mockResolvedValue(pack);
    expect(
      await code(
        h.service.feedback('u1', 'p1', { reaction: 'down', quizId: 'q9' }),
      ),
    ).toBe('QUIZ_NOT_IN_PACK');
  });

  it('records an item reaction; boring never reports', async () => {
    const h = setup();
    h.prisma.aiPack.findUnique.mockResolvedValue(pack);
    const r = await h.service.feedback('u1', 'p1', {
      reaction: 'down',
      quizId: 'q1',
      reason: 'boring',
    });
    expect(r).toEqual({ ok: true, reported: false });
    expect(h.prisma.aiPackItem.update).toHaveBeenCalledWith({
      where: { packId_quizId: { packId: 'p1', quizId: 'q1' } },
      data: { reaction: 'down', reason: 'boring' },
    });
    expect(h.curation.report).not.toHaveBeenCalled();
  });

  it('a wrong-answer thumbs-down on a human quiz is not reported', async () => {
    const h = setup();
    h.prisma.aiPack.findUnique.mockResolvedValue(pack);
    h.prisma.quiz.findUnique.mockResolvedValue(
      quiz('q1', { author: { username: 'someone' } }),
    );
    const r = await h.service.feedback('u1', 'p1', {
      reaction: 'down',
      quizId: 'q1',
      reason: 'wrong_answer',
    });
    expect(r.reported).toBe(false);
    expect(h.curation.report).not.toHaveBeenCalled();
  });

  it('reports a generated quiz and pulls it at the third open report', async () => {
    const h = setup();
    h.prisma.aiPack.findUnique.mockResolvedValue(pack);
    h.prisma.quiz.findUnique.mockResolvedValue(
      quiz('q1', { status: 'UNLISTED', author: { username: 'lamma_ai' } }),
    );
    h.prisma.report.count.mockResolvedValueOnce(2);
    let r = await h.service.feedback('u1', 'p1', {
      reaction: 'down',
      quizId: 'q1',
      reason: 'offensive',
    });
    expect(r.reported).toBe(true);
    expect(h.curation.report).toHaveBeenCalledWith('u1', {
      targetType: 'QUIZ',
      targetId: 'q1',
      reason: 'offensive',
      details: 'AI pack p1',
    });
    expect(h.prisma.quiz.update).not.toHaveBeenCalled();

    h.prisma.report.count.mockResolvedValueOnce(3);
    r = await h.service.feedback('u1', 'p1', {
      reaction: 'down',
      quizId: 'q1',
      reason: 'wrong_answer',
    });
    expect(h.prisma.quiz.update).toHaveBeenCalledWith({
      where: { id: 'q1' },
      data: { status: 'REMOVED', removedAt: expect.any(Date) },
    });
    expect(h.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ai.pack_quiz_removed' }),
    );
  });

  it('does not remove an already removed quiz again', async () => {
    const h = setup();
    h.prisma.aiPack.findUnique.mockResolvedValue(pack);
    h.prisma.quiz.findUnique.mockResolvedValue(
      quiz('q1', { status: 'REMOVED', author: { username: 'lamma_ai' } }),
    );
    h.prisma.report.count.mockResolvedValue(5);
    await h.service.feedback('u1', 'p1', {
      reaction: 'down',
      quizId: 'q1',
      reason: 'wrong_answer',
    });
    expect(h.prisma.quiz.update).not.toHaveBeenCalled();
  });
});

describe('PackService admin', () => {
  it('adminList joins the generated quiz review notes', async () => {
    const h = setup();
    h.prisma.aiPack.findMany.mockResolvedValue([
      packRow({
        id: 'a',
        generatedQuizId: 'g1',
        user: { id: 'u1' },
        usage: { calls: 3 },
      }),
      packRow({ id: 'b', user: { id: 'u2' } }),
    ]);
    h.prisma.quiz.findMany.mockResolvedValue([
      { id: 'g1', reviewNotes: { verdict: 'pass' }, status: 'UNLISTED' },
    ]);
    h.prisma.aiPack.count.mockResolvedValue(2);
    const page = await h.service.adminList({ status: 'READY' });
    expect(h.prisma.aiPack.findMany.mock.calls[0][0]).toMatchObject({
      where: { status: 'READY' },
      skip: 0,
      take: 30,
    });
    expect(h.prisma.aiPack.count).toHaveBeenCalledWith({
      where: { status: 'READY' },
    });
    expect(page.items[0]).toMatchObject({
      id: 'a',
      user: { id: 'u1' },
      usage: { calls: 3 },
      generatedQuiz: { id: 'g1', status: 'UNLISTED' },
    });
    expect(page.items[1].generatedQuiz).toBeNull();
    expect(page).toMatchObject({ total: 2, page: 0, pageSize: 30 });
  });

  it('adminList skips the notes query when nothing was generated', async () => {
    const h = setup();
    h.prisma.aiPack.findMany.mockResolvedValue([packRow({ user: null })]);
    await h.service.adminList();
    expect(h.prisma.aiPack.findMany.mock.calls[0][0].where).toEqual({});
    expect(h.prisma.quiz.findMany).not.toHaveBeenCalled();
  });

  it('adminRetract 404s for an unknown pack', async () => {
    const h = setup();
    h.prisma.aiPack.findUnique.mockResolvedValue(null);
    expect(await code(h.service.adminRetract('a', 'p1'))).toBe(
      'PACK_NOT_FOUND',
    );
  });

  it('adminRetract expires the pack and removes its generated quiz', async () => {
    const h = setup();
    h.prisma.aiPack.findUnique.mockResolvedValue({
      id: 'p1',
      generatedQuizId: 'g1',
      status: 'READY',
    });
    expect(await h.service.adminRetract('admin', 'p1')).toEqual({ ok: true });
    expect(h.prisma.$transaction.mock.calls[0][0]).toHaveLength(2);
    expect(h.prisma.quiz.update).toHaveBeenCalledWith({
      where: { id: 'g1' },
      data: { status: 'REMOVED', removedAt: expect.any(Date) },
    });
    expect(h.prisma.aiPack.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { status: 'EXPIRED' },
    });
    expect(h.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'admin',
        action: 'ai.pack_retracted',
        metadata: { generatedQuizId: 'g1' },
      }),
    );
  });

  it('adminRetract of a rules pack touches no quiz', async () => {
    const h = setup();
    h.prisma.aiPack.findUnique.mockResolvedValue({
      id: 'p1',
      generatedQuizId: null,
      status: 'READY',
    });
    await h.service.adminRetract('admin', 'p1');
    expect(h.prisma.$transaction.mock.calls[0][0]).toHaveLength(1);
    expect(h.prisma.quiz.update).not.toHaveBeenCalled();
  });
});

describe('PackService.sweep', () => {
  it('fails stale pending packs, refunds AI quota, releases locks and expires old packs', async () => {
    const h = setup();
    const created = new Date(Date.now() - 3600_000);
    h.prisma.aiPack.findMany.mockResolvedValue([
      { id: 'a', userId: 'u1', createdAt: created, generator: 'AI' },
      { id: 'b', userId: 'u2', createdAt: created, generator: 'RULES' },
    ]);
    h.prisma.aiPack.updateMany.mockResolvedValue({ count: 4 });
    await h.service.sweep();
    expect(h.prisma.withAdvisoryLock).toHaveBeenCalled();
    expect(h.prisma.aiPack.update).toHaveBeenCalledWith({
      where: { id: 'a' },
      data: { status: 'FAILED', failReason: 'timeout' },
    });
    expect(h.limits.refundUserQuota).toHaveBeenCalledTimes(1);
    expect(h.limits.refundUserQuota).toHaveBeenCalledWith('u1', created);
    expect(h.limits.releaseInflight.mock.calls).toEqual([['u1'], ['u2']]);
    expect(h.prisma.aiPack.updateMany.mock.calls[0][0]).toMatchObject({
      where: { status: 'READY' },
      data: { status: 'EXPIRED' },
    });
  });
});
