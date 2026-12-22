import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { makeAudit, makePrisma, makeRedis } from '../../test/kit/mocks';
import { CurationService, REPORT_MAILS_PER_HOUR } from './curation.service';

function setup(opts: { aiAvailable?: boolean } = {}) {
  const prisma = makePrisma();
  const audit = makeAudit();
  const ai = {
    isAvailable: jest.fn(() => opts.aiAvailable ?? false),
    generateJson: jest.fn().mockResolvedValue({
      data: { likely: 'valid', severity: 'low', note: 'n' },
    }),
  };
  const push = { send: jest.fn().mockResolvedValue('push') };
  const moderation = {
    ban: jest.fn().mockResolvedValue({}),
    warn: jest.fn().mockResolvedValue({}),
  };
  const watches = { endClosed: jest.fn().mockResolvedValue(undefined) };
  const mail = {
    sendReportNotificationEmail: jest.fn().mockResolvedValue(undefined),
  };
  const redis = makeRedis();
  const service = new CurationService(
    prisma as any,
    audit as any,
    ai as any,
    push as any,
    moderation as any,
    watches as any,
    mail as any,
    redis as any,
  );
  return {
    service,
    prisma,
    audit,
    ai,
    push,
    moderation,
    watches,
    mail,
  };
}

function roles(
  prisma: ReturnType<typeof makePrisma>,
  r: {
    isAdmin?: boolean;
    trustLevel?: number;
    subs?: readonly string[];
    cats?: readonly string[];
  } = {},
) {
  prisma.user.findUnique.mockResolvedValue({
    isAdmin: r.isAdmin ?? false,
    trustLevel: r.trustLevel ?? 0,
  });
  prisma.curatorAssignment.findMany.mockResolvedValue(
    (r.subs ?? []).map((subcategoryId) => ({ subcategoryId })),
  );
  prisma.editorAssignment.findMany.mockResolvedValue(
    (r.cats ?? []).map((categoryId) => ({ categoryId })),
  );
}

const QUIZ = {
  id: 'q1',
  status: 'LAB',
  categoryId: 'c1',
  subcategoryId: 's1',
  authorId: 'author',
};

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as { getResponse(): { code: string } }).getResponse().code;
  }
  throw new Error('expected a rejection');
};

const flush = () => new Promise((r) => setImmediate(r));

describe('CurationService roles', () => {
  it('rolesOf collects admin, trust and assignments', async () => {
    const { service, prisma } = setup();
    roles(prisma, { trustLevel: 2, subs: ['s1'], cats: ['c1'] });
    expect(await service.rolesOf('u1')).toEqual({
      isAdmin: false,
      trustLevel: 2,
      curatorOf: [{ subcategoryId: 's1' }],
      editorOf: [{ categoryId: 'c1' }],
    });
  });

  it('rolesOf defaults for an unknown user', async () => {
    const { service, prisma } = setup();
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.curatorAssignment.findMany.mockResolvedValue([]);
    prisma.editorAssignment.findMany.mockResolvedValue([]);
    const r = await service.rolesOf('u1');
    expect(r.isAdmin).toBe(false);
    expect(r.trustLevel).toBe(0);
  });
});

describe('CurationService picks', () => {
  it('404s for a missing or removed quiz', async () => {
    const { service, prisma } = setup();
    prisma.quiz.findUnique.mockResolvedValueOnce(null);
    expect(await code(service.pick('u1', 'q1', { type: 'CURATOR' }))).toBe(
      'QUIZ_NOT_FOUND',
    );
    prisma.quiz.findUnique.mockResolvedValueOnce({
      ...QUIZ,
      status: 'REMOVED',
    });
    await expect(
      service.pick('u1', 'q1', { type: 'CURATOR' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it.each([
    ['CURATOR', { subs: ['s1'] }, true],
    ['CURATOR', { subs: ['s2'] }, false],
    ['CURATOR', { cats: ['c1'] }, false],
    ['EDITOR', { cats: ['c1'] }, true],
    ['EDITOR', { subs: ['s1'] }, false],
    ['FEATURED', { cats: ['c1'] }, true],
    ['FEATURED', { subs: ['s1'] }, false],
    ['FEATURED', { isAdmin: true }, true],
  ] as const)('%s pick with %j allowed=%s', async (type, r, allowed) => {
    const { service, prisma } = setup();
    roles(prisma, r);
    prisma.quiz.findUnique.mockResolvedValue(QUIZ);
    prisma.pick.create.mockResolvedValue({ id: 'pk' });
    const p = service.pick('u1', 'q1', { type });
    if (allowed) await expect(p).resolves.toBeDefined();
    else expect(await code(p)).toBe('NOT_CURATOR');
  });

  it('a curator of nothing cannot pick a quiz without a subcategory', async () => {
    const { service, prisma } = setup();
    roles(prisma, { subs: ['s1'] });
    prisma.quiz.findUnique.mockResolvedValue({ ...QUIZ, subcategoryId: null });
    await expect(
      service.pick('u1', 'q1', { type: 'CURATOR' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it.each(['DRAFT', 'REVIEW', 'UNLISTED'])(
    'a %s quiz is not pickable',
    async (status) => {
      const { service, prisma } = setup();
      roles(prisma, { isAdmin: true });
      prisma.quiz.findUnique.mockResolvedValue({ ...QUIZ, status });
      await expect(
        service.pick('u1', 'q1', { type: 'CURATOR' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(await code(service.pick('u1', 'q1', { type: 'CURATOR' }))).toBe(
        'QUIZ_NOT_PICKABLE',
      );
    },
  );

  it('raises the status, records the pick and audits it', async () => {
    const { service, prisma, audit } = setup();
    roles(prisma, { subs: ['s1'] });
    prisma.quiz.findUnique.mockResolvedValue(QUIZ);
    prisma.pick.create.mockResolvedValue({ id: 'pk' });
    const r = await service.pick('u1', 'q1', { type: 'CURATOR', note: 'n' });
    expect(r).toEqual({ pick: { id: 'pk' }, status: 'CURATOR_PICK' });
    expect(prisma.pick.create).toHaveBeenCalledWith({
      data: { quizId: 'q1', type: 'CURATOR', byUserId: 'u1', note: 'n' },
    });
    expect(prisma.quiz.update.mock.calls[0][0].data).toEqual({
      status: 'CURATOR_PICK',
    });
    await flush();
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'curation.pick.curator' }),
    );
  });

  it('never lowers a higher status', async () => {
    const { service, prisma } = setup();
    roles(prisma, { isAdmin: true });
    prisma.quiz.findUnique.mockResolvedValue({ ...QUIZ, status: 'FEATURED' });
    const r = await service.pick('u1', 'q1', { type: 'CURATOR' });
    expect(r.status).toBe('FEATURED');
  });

  it('a FEATURED pick stamps featuredAt', async () => {
    const { service, prisma } = setup();
    roles(prisma, { isAdmin: true });
    prisma.quiz.findUnique.mockResolvedValue(QUIZ);
    await service.pick('u1', 'q1', { type: 'FEATURED' });
    expect(prisma.quiz.update.mock.calls[0][0].data).toEqual({
      status: 'FEATURED',
      featuredAt: expect.any(Date),
    });
  });

  it('unpick falls back to the best remaining pick', async () => {
    const { service, prisma } = setup();
    roles(prisma, { isAdmin: true });
    prisma.quiz.findUnique.mockResolvedValue({ ...QUIZ, status: 'FEATURED' });
    prisma.pick.findMany.mockResolvedValue([
      { type: 'CURATOR' },
      { type: 'EDITOR' },
    ]);
    expect(await service.unpick('u1', 'q1', 'FEATURED')).toEqual({
      status: 'EDITOR_PICK',
    });
    expect(prisma.pick.deleteMany).toHaveBeenCalledWith({
      where: { quizId: 'q1', type: 'FEATURED' },
    });
    expect(prisma.quiz.update.mock.calls[0][0].data).toEqual({
      status: 'EDITOR_PICK',
      featuredAt: null,
    });
  });

  it('unpick with no picks left returns to LAB', async () => {
    const { service, prisma } = setup();
    roles(prisma, { subs: ['s1'] });
    prisma.quiz.findUnique.mockResolvedValue({
      ...QUIZ,
      status: 'CURATOR_PICK',
    });
    prisma.pick.findMany.mockResolvedValue([]);
    expect(await service.unpick('u1', 'q1', 'CURATOR')).toEqual({
      status: 'LAB',
    });
    expect(prisma.quiz.update.mock.calls[0][0].data).toEqual({
      status: 'LAB',
    });
  });

  it('unpick checks the same permission as pick', async () => {
    const { service, prisma } = setup();
    roles(prisma, { subs: ['s1'] });
    prisma.quiz.findUnique.mockResolvedValue(QUIZ);
    expect(await code(service.unpick('u1', 'q1', 'FEATURED'))).toBe(
      'NOT_CURATOR',
    );
    expect(prisma.pick.deleteMany).not.toHaveBeenCalled();
  });

  it('unpick refuses an unknown pick type before touching the database', async () => {
    const { service, prisma } = setup();
    roles(prisma, { isAdmin: true });
    prisma.quiz.findUnique.mockResolvedValue(QUIZ);
    await expect(
      service.unpick('u1', 'q1', 'BOGUS' as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.pick.deleteMany).not.toHaveBeenCalled();
  });
});

describe('CurationService.queue', () => {
  it('is forbidden without any role', async () => {
    const { service, prisma } = setup();
    roles(prisma);
    expect(await code(service.queue('u1'))).toBe('NOT_CURATOR');
  });

  it('shows a curator the LAB and CURATOR_PICK quizzes of their areas', async () => {
    const { service, prisma } = setup();
    roles(prisma, { subs: ['s1'], cats: ['c9'] });
    prisma.quiz.findMany.mockResolvedValue([{ id: 'a' }, { id: 'b' }]);
    const page = await service.queue('u1', undefined, undefined, 1);
    const args = prisma.quiz.findMany.mock.calls[0][0];
    expect(args.where).toEqual({
      status: { in: ['LAB', 'CURATOR_PICK'] },
      OR: [{ subcategoryId: { in: ['s1'] } }, { categoryId: { in: ['c9'] } }],
    });
    expect(page).toEqual({ items: [{ id: 'a' }], nextCursor: 'a' });
  });

  it('an admin sees everything, optionally one subcategory', async () => {
    const { service, prisma } = setup();
    roles(prisma, { isAdmin: true });
    prisma.quiz.findMany.mockResolvedValue([]);
    await service.queue('u1');
    expect(prisma.quiz.findMany.mock.calls[0][0].where).toEqual({
      status: { in: ['LAB', 'CURATOR_PICK'] },
    });
    await service.queue('u1', 's7', 'cur');
    const args = prisma.quiz.findMany.mock.calls[1][0];
    expect(args.where.subcategoryId).toBe('s7');
    expect(args.cursor).toEqual({ id: 'cur' });
    expect(args.skip).toBe(1);
  });
});

describe('CurationService admin', () => {
  it('moderate sets the status, stamps removals and audits', async () => {
    const { service, prisma, audit } = setup();
    prisma.quiz.findUnique.mockResolvedValue(QUIZ);
    expect(
      await service.moderate('a', 'q1', { status: 'REMOVED', reason: 'x' }),
    ).toEqual({ status: 'REMOVED' });
    expect(prisma.quiz.update.mock.calls[0][0].data).toEqual({
      status: 'REMOVED',
      removedAt: expect.any(Date),
    });
    await service.moderate('a', 'q1', { status: 'UNLISTED' });
    expect(prisma.quiz.update.mock.calls[1][0].data).toEqual({
      status: 'UNLISTED',
    });
    await flush();
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'curation.moderate',
        metadata: { status: 'REMOVED', reason: 'x' },
      }),
    );
  });

  it('approving a quiz that waited for review lists it and tells its author', async () => {
    const { service, prisma, push } = setup();
    prisma.quiz.findUnique.mockResolvedValue({
      ...QUIZ,
      status: 'REVIEW',
      title: 'Family night',
    });
    await service.moderate('a', 'q1', { status: 'LAB' });
    expect(prisma.quiz.update.mock.calls[0][0].data).toEqual({ status: 'LAB' });
    await flush();
    expect(push.send).toHaveBeenCalledWith(QUIZ.authorId, {
      kind: 'quiz_approved',
      vars: { title: 'Family night' },
      data: { quizId: 'q1', status: 'LAB' },
    });
  });

  it('declining gives the pack back to its author, with the reason', async () => {
    const { service, prisma, push } = setup();
    prisma.quiz.findUnique.mockResolvedValue({
      ...QUIZ,
      status: 'REVIEW',
      title: 'Family night',
    });
    await service.moderate('a', 'q1', {
      status: 'PRIVATE',
      reason: 'Two answers are wrong',
    });
    expect(prisma.quiz.update.mock.calls[0][0].data).toEqual({
      status: 'PRIVATE',
    });
    await flush();
    expect(push.send).toHaveBeenCalledWith(QUIZ.authorId, {
      kind: 'quiz_declined',
      vars: { title: 'Family night' },
      bodyOverride: 'Two answers are wrong',
      data: {
        quizId: 'q1',
        status: 'PRIVATE',
        reason: 'Two answers are wrong',
      },
    });
  });

  it('a curated quiz never goes back to private, and moderation outside review tells nobody', async () => {
    const { service, prisma, push } = setup();
    prisma.quiz.findUnique.mockResolvedValue({ ...QUIZ, status: 'FEATURED' });
    expect(await code(service.moderate('a', 'q1', { status: 'PRIVATE' }))).toBe(
      'QUIZ_CURATED',
    );
    await service.moderate('a', 'q1', { status: 'UNLISTED' });
    await flush();
    expect(push.send).not.toHaveBeenCalled();
  });

  it('moderate 404s for a removed quiz', async () => {
    const { service, prisma } = setup();
    prisma.quiz.findUnique.mockResolvedValue({ ...QUIZ, status: 'REMOVED' });
    expect(await code(service.moderate('a', 'q1', { status: 'LAB' }))).toBe(
      'QUIZ_NOT_FOUND',
    );
  });

  it('assignCurator replaces the curator and raises trust to 2', async () => {
    const { service, prisma } = setup();
    prisma.user.findUnique.mockResolvedValue({ id: 'u1' });
    prisma.subcategory.findUnique.mockResolvedValue({ id: 's1' });
    prisma.curatorAssignment.upsert.mockResolvedValue({ id: 'ca' });
    expect(
      await service.assignCurator('a', { userId: 'u1', subcategoryId: 's1' }),
    ).toEqual({ id: 'ca' });
    expect(prisma.curatorAssignment.upsert.mock.calls[0][0]).toMatchObject({
      where: { subcategoryId: 's1' },
      update: { userId: 'u1' },
      create: { userId: 'u1', subcategoryId: 's1' },
    });
    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: 'u1', trustLevel: { lt: 2 } },
      data: { trustLevel: 2 },
    });
  });

  it.each([
    ['user', null, { id: 's1' }, 'USER_NOT_FOUND'],
    ['subcategory', { id: 'u1' }, null, 'SUBCATEGORY_NOT_FOUND'],
  ])(
    'assignCurator 404s for an unknown %s',
    async (_l, user, sub, expected) => {
      const { service, prisma } = setup();
      prisma.user.findUnique.mockResolvedValue(user);
      prisma.subcategory.findUnique.mockResolvedValue(sub);
      expect(
        await code(
          service.assignCurator('a', { userId: 'u1', subcategoryId: 's1' }),
        ),
      ).toBe(expected);
      expect(prisma.curatorAssignment.upsert).not.toHaveBeenCalled();
    },
  );

  it('assignEditor upserts and raises trust to 3', async () => {
    const { service, prisma } = setup();
    prisma.user.findUnique.mockResolvedValue({ id: 'u1' });
    prisma.category.findUnique.mockResolvedValue({ id: 'c1' });
    await service.assignEditor('a', { userId: 'u1', categoryId: 'c1' });
    expect(prisma.editorAssignment.upsert.mock.calls[0][0].where).toEqual({
      userId_categoryId: { userId: 'u1', categoryId: 'c1' },
    });
    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: 'u1', trustLevel: { lt: 3 } },
      data: { trustLevel: 3 },
    });
  });

  it.each([
    ['user', null, { id: 'c1' }, 'USER_NOT_FOUND'],
    ['category', { id: 'u1' }, null, 'CATEGORY_NOT_FOUND'],
  ])('assignEditor 404s for an unknown %s', async (_l, user, cat, expected) => {
    const { service, prisma } = setup();
    prisma.user.findUnique.mockResolvedValue(user);
    prisma.category.findUnique.mockResolvedValue(cat);
    expect(
      await code(service.assignEditor('a', { userId: 'u1', categoryId: 'c1' })),
    ).toBe(expected);
    expect(prisma.editorAssignment.upsert).not.toHaveBeenCalled();
  });

  it('removeCurator and removeEditor delete the assignment', async () => {
    const { service, prisma } = setup();
    expect(await service.removeCurator('s1')).toEqual({ removed: true });
    expect(prisma.curatorAssignment.deleteMany).toHaveBeenCalledWith({
      where: { subcategoryId: 's1' },
    });
    expect(await service.removeEditor('u1', 'c1')).toEqual({ removed: true });
    expect(prisma.editorAssignment.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u1', categoryId: 'c1' },
    });
  });

  it('apply records an application and says whether the seat is open', async () => {
    const { service, prisma, audit } = setup();
    prisma.subcategory.findUnique.mockResolvedValueOnce(null);
    expect(
      await code(service.apply('u1', { subcategoryId: 's1', note: 'n' })),
    ).toBe('SUBCATEGORY_NOT_FOUND');
    prisma.subcategory.findUnique.mockResolvedValueOnce({
      id: 's1',
      curators: [],
    });
    expect(
      await service.apply('u1', { subcategoryId: 's1', note: 'n' }),
    ).toEqual({ received: true, open: true });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'curation.apply',
        resourceId: 's1',
        metadata: { note: 'n', open: true },
      }),
    );
    prisma.subcategory.findUnique.mockResolvedValueOnce({
      id: 's1',
      curators: [{ userId: 'x' }],
    });
    expect(
      (await service.apply('u1', { subcategoryId: 's1', note: 'n' })).open,
    ).toBe(false);
  });

  it('applications reads the audit log with paging', async () => {
    const { service, prisma } = setup();
    prisma.auditLog.findMany.mockResolvedValue([{ id: 'b' }]);
    prisma.auditLog.count.mockResolvedValue(2);
    const page = await service.applications({ page: 1, pageSize: 1 });
    expect(prisma.auditLog.findMany.mock.calls[0][0]).toMatchObject({
      where: { action: 'curation.apply' },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip: 1,
      take: 1,
    });
    expect(prisma.auditLog.count).toHaveBeenCalledWith({
      where: { action: 'curation.apply' },
    });
    expect(page).toEqual({
      items: [{ id: 'b' }],
      total: 2,
      page: 1,
      pageSize: 1,
    });
  });
});

describe('CurationService reports', () => {
  const dto = {
    targetType: 'QUIZ' as const,
    targetId: 'q1',
    reason: 'wrong_answer',
    details: 'd',
  };

  it('dedupes an open report by the same reporter', async () => {
    const { service, prisma } = setup();
    prisma.report.findFirst.mockResolvedValue({ id: 'r0' });
    expect(await service.report('u1', dto)).toEqual({
      id: 'r0',
      duplicate: true,
    });
    expect(prisma.report.create).not.toHaveBeenCalled();
  });

  it('creates a report without triage when the AI is off', async () => {
    const { service, prisma, ai } = setup();
    prisma.report.findFirst.mockResolvedValue(null);
    prisma.report.create.mockResolvedValue({ id: 'r1' });
    expect(await service.report('u1', dto)).toEqual({
      id: 'r1',
      duplicate: false,
    });
    expect(prisma.report.create.mock.calls[0][0].data).toEqual({
      reporterId: 'u1',
      targetType: 'QUIZ',
      targetId: 'q1',
      reason: 'wrong_answer',
      details: 'd',
    });
    await flush();
    expect(ai.generateJson).not.toHaveBeenCalled();
  });

  it('mails the team what was reported, without the code of a private room', async () => {
    const { service, prisma, mail } = setup();
    prisma.room.findUnique.mockResolvedValue({ id: 'room1' });
    prisma.room.findMany.mockResolvedValue([
      {
        id: 'room1',
        code: '123456',
        visibility: 'PRIVATE',
        title: null,
        status: 'OPEN',
        host: { id: 'h', name: 'Sara', username: 'sara' },
      },
    ]);
    prisma.report.findFirst.mockResolvedValue(null);
    prisma.report.create.mockResolvedValue({ id: 'r1' });
    prisma.user.findUnique.mockResolvedValue({ name: null, username: 'omar' });
    await service.report('u1', {
      targetType: 'ROOM',
      targetId: 'room1',
      reason: 'harassment',
    });
    await flush();
    await flush();
    expect(mail.sendReportNotificationEmail).toHaveBeenCalledWith({
      targetType: 'ROOM',
      target: 'Sara',
      reason: 'harassment',
      details: undefined,
      reporter: '@omar',
    });
  });

  it('stops mailing after the hourly number, and still files the report', async () => {
    const { service, prisma, mail } = setup();
    prisma.report.findFirst.mockResolvedValue(null);
    prisma.report.create.mockResolvedValue({ id: 'r1' });
    prisma.quiz.findMany.mockResolvedValue([]);
    for (let i = 0; i <= REPORT_MAILS_PER_HOUR; i++)
      await service.report('u1', dto);
    await flush();
    await flush();
    expect(prisma.report.create).toHaveBeenCalledTimes(
      REPORT_MAILS_PER_HOUR + 1,
    );
    expect(mail.sendReportNotificationEmail).toHaveBeenCalledTimes(
      REPORT_MAILS_PER_HOUR,
    );
  });

  it('refuses a report about a room that does not exist', async () => {
    const { service, prisma } = setup();
    prisma.room.findUnique.mockResolvedValue(null);
    expect(
      await code(
        service.report('u1', { ...dto, targetType: 'ROOM', targetId: 'no' }),
      ),
    ).toBe('ROOM_NOT_FOUND');
    expect(prisma.report.create).not.toHaveBeenCalled();
  });

  it('triages a quiz report in the background when the AI is on', async () => {
    const { service, prisma, ai } = setup({ aiAvailable: true });
    prisma.report.findFirst.mockResolvedValue(null);
    prisma.report.create.mockResolvedValue({ id: 'r1' });
    prisma.report.findUnique.mockResolvedValue({
      id: 'r1',
      targetId: 'q1',
      reason: 'wrong_answer',
      details: null,
    });
    prisma.quiz.findUnique.mockResolvedValue({
      title: 'T',
      versions: [{ doc: { items: [] } }],
    });
    await service.report('u1', dto);
    await flush();
    await flush();
    expect(ai.generateJson.mock.calls[0][0].user).toContain('Quiz: T');
    expect(prisma.report.update).toHaveBeenCalledWith({
      where: { id: 'r1' },
      data: { aiVerdict: { likely: 'valid', severity: 'low', note: 'n' } },
    });
  });

  it('does not triage reports on other targets', async () => {
    const { service, prisma, ai } = setup({ aiAvailable: true });
    prisma.report.findFirst.mockResolvedValue(null);
    prisma.report.create.mockResolvedValue({ id: 'r1' });
    await service.report('u1', { ...dto, targetType: 'COMMENT' });
    await flush();
    expect(ai.generateJson).not.toHaveBeenCalled();
  });

  it('reports lists by status with paging', async () => {
    const { service, prisma } = setup();
    prisma.report.findMany.mockResolvedValue([]);
    prisma.report.count.mockResolvedValue(0);
    await expect(service.reports()).resolves.toEqual({
      items: [],
      total: 0,
      page: 0,
      pageSize: 50,
    });
    expect(prisma.report.findMany.mock.calls[0][0].where).toEqual({
      status: 'OPEN',
    });
    await service.reports('DISMISSED', { page: 2 });
    expect(prisma.report.findMany.mock.calls[1][0]).toMatchObject({
      where: { status: 'DISMISSED' },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip: 100,
      take: 50,
    });
    expect(prisma.report.count).toHaveBeenLastCalledWith({
      where: { status: 'DISMISSED' },
    });
  });

  describe('resolve', () => {
    const report = (over: Record<string, unknown> = {}) => ({
      id: 'r1',
      targetType: 'QUIZ',
      targetId: 'q1',
      reason: 'spam',
      ...over,
    });

    it('404s for an unknown report', async () => {
      const { service, prisma } = setup();
      prisma.report.findUnique.mockResolvedValue(null);
      expect(
        await code(service.resolve('a', 'r1', { action: 'dismiss' })),
      ).toBe('REPORT_NOT_FOUND');
    });

    it('dismiss only closes the report', async () => {
      const { service, prisma } = setup();
      prisma.report.findUnique.mockResolvedValue(report());
      prisma.report.update.mockResolvedValue({ status: 'DISMISSED' });
      await service.resolve('a', 'r1', { action: 'dismiss' });
      expect(prisma.quiz.updateMany).not.toHaveBeenCalled();
      expect(prisma.report.update.mock.calls[0][0].data).toEqual({
        status: 'DISMISSED',
        resolvedById: 'a',
        resolvedAt: expect.any(Date),
      });
    });

    it.each([
      ['unlist', { status: 'UNLISTED' }],
      ['remove', { status: 'REMOVED', removedAt: expect.any(Date) }],
    ] as const)('%s changes the quiz', async (action, data) => {
      const { service, prisma } = setup();
      prisma.report.findUnique.mockResolvedValue(report());
      await service.resolve('a', 'r1', { action });
      expect(prisma.quiz.updateMany).toHaveBeenCalledWith({
        where: { id: 'q1' },
        data,
      });
      expect(prisma.report.update.mock.calls[0][0].data.status).toBe(
        'ACTIONED',
      );
    });

    it('unlist on a comment report leaves quizzes alone', async () => {
      const { service, prisma } = setup();
      prisma.report.findUnique.mockResolvedValue(
        report({ targetType: 'COMMENT' }),
      );
      await service.resolve('a', 'r1', { action: 'unlist' });
      expect(prisma.quiz.updateMany).not.toHaveBeenCalled();
    });

    it('delete_comment soft-deletes a reported comment only', async () => {
      const { service, prisma } = setup();
      prisma.report.findUnique.mockResolvedValue(
        report({ targetType: 'COMMENT', targetId: 'c1' }),
      );
      await service.resolve('a', 'r1', { action: 'delete_comment' });
      expect(prisma.comment.updateMany).toHaveBeenCalledWith({
        where: { id: 'c1' },
        data: { deletedAt: expect.any(Date) },
      });
      prisma.report.findUnique.mockResolvedValue(report());
      await service.resolve('a', 'r1', { action: 'delete_comment' });
      expect(prisma.comment.updateMany).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['USER', 'u9', undefined],
      ['QUIZ', 'q1', { authorId: 'u9' }],
      ['COMMENT', 'c1', { userId: 'u9' }],
    ])('ban_user on a %s report bans its owner', async (type, id, owner) => {
      const { service, prisma, moderation } = setup();
      prisma.report.findUnique.mockResolvedValue(
        report({ targetType: type, targetId: id }),
      );
      prisma.quiz.findUnique.mockResolvedValue(owner);
      prisma.comment.findUnique.mockResolvedValue(owner);
      await service.resolve('a', 'r1', { action: 'ban_user', note: 'bye' });
      expect(moderation.ban).toHaveBeenCalledWith(
        'a',
        'u9',
        { reason: 'bye' },
        'admin',
      );
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('warn_user warns the owner through moderation', async () => {
      const { service, prisma, moderation } = setup();
      prisma.report.findUnique.mockResolvedValue(
        report({ targetType: 'QUIZ', targetId: 'q1' }),
      );
      prisma.quiz.findUnique.mockResolvedValue({ authorId: 'u9' });
      await service.resolve('a', 'r1', { action: 'warn_user' });
      expect(moderation.warn).toHaveBeenCalledWith(
        'a',
        'u9',
        { reason: 'spam' },
        'admin',
      );
      expect(moderation.ban).not.toHaveBeenCalled();
      expect(prisma.report.update.mock.calls[0][0].data.status).toBe(
        'ACTIONED',
      );
    });

    it('ban_user without a resolvable owner bans nobody', async () => {
      const { service, prisma, moderation } = setup();
      prisma.report.findUnique.mockResolvedValue(
        report({ targetType: 'ROOM', targetId: 'room' }),
      );
      await service.resolve('a', 'r1', { action: 'ban_user' });
      expect(moderation.ban).not.toHaveBeenCalled();
      expect(prisma.report.update.mock.calls[0][0].data.status).toBe(
        'ACTIONED',
      );
    });

    it('ban_user falls back to the report reason', async () => {
      const { service, prisma, moderation } = setup();
      prisma.report.findUnique.mockResolvedValue(
        report({ targetType: 'USER', targetId: 'u9' }),
      );
      await service.resolve('a', 'r1', { action: 'ban_user' });
      expect(moderation.ban).toHaveBeenCalledWith(
        'a',
        'u9',
        { reason: 'spam' },
        'admin',
      );
    });
  });
});
