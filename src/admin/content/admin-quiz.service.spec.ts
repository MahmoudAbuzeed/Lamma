import { HttpException } from '@nestjs/common';
import { makeAudit, makePrisma, PrismaMock } from '../../../test/kit/mocks';
import {
  AdminQuizService,
  catalogSlugOf,
  sourceOf,
} from './admin-quiz.service';

describe('AdminQuizService', () => {
  let prisma: PrismaMock;
  let quizzes: Record<string, jest.Mock>;
  let curation: Record<string, jest.Mock>;
  let audit: ReturnType<typeof makeAudit>;
  let svc: AdminQuizService;

  const quiz = (over: Record<string, unknown> = {}) => ({
    id: 'q1',
    authorId: 'player-1',
    tags: [],
    status: 'REVIEW',
    format: 'CLASSIC',
    ...over,
  });

  beforeEach(() => {
    prisma = makePrisma();
    prisma.quiz.findUnique.mockResolvedValue(quiz());
    prisma.pick.count.mockResolvedValue(0);
    quizzes = {
      createDraft: jest.fn().mockResolvedValue({ id: 'new-1' }),
      getDraft: jest.fn().mockResolvedValue({
        id: 'q1',
        tags: [],
        difficulty: 'MEDIUM',
        doc: { format: 'CLASSIC', settings: {}, items: [] },
        problems: [],
      }),
      updateDraft: jest.fn().mockResolvedValue({}),
      publishAsAdmin: jest.fn().mockResolvedValue({
        id: 'q1',
        previousStatus: 'REVIEW',
        status: 'LAB',
        publishedVersion: 2,
      }),
      version: jest.fn(),
      restoreVersion: jest.fn(),
    };
    curation = {
      pick: jest.fn().mockResolvedValue({ status: 'FEATURED' }),
      unpick: jest.fn().mockResolvedValue({ status: 'LAB' }),
      announceDecision: jest.fn().mockResolvedValue(undefined),
    };
    audit = makeAudit();
    svc = new AdminQuizService(
      prisma as never,
      quizzes as never,
      curation as never,
      audit as never,
      { id: jest.fn().mockResolvedValue('house-1') } as never,
    );
  });

  it('tells a quiz’s source and catalogue slug from its tags and author', () => {
    expect(catalogSlugOf(['party', 'catalog:capitals-1'])).toBe('capitals-1');
    expect(catalogSlugOf(['party'])).toBeNull();
    expect(
      sourceOf({ tags: ['catalog:x'], author: { username: 'lamma' } }),
    ).toBe('catalog');
    expect(sourceOf({ tags: [], author: { username: 'lamma' } })).toBe('house');
    expect(sourceOf({ tags: [], author: { username: 'lamma_ai' } })).toBe('ai');
    expect(sourceOf({ tags: [], author: { username: null } })).toBe(
      'community',
    );
  });

  it('makes a new pack as «لمّة», past the studio flag, and audits it', async () => {
    await svc.create('admin-1', { title: 'عواصم', format: 'CLASSIC' } as never);
    expect(quizzes.createDraft).toHaveBeenCalledWith(
      'house-1',
      expect.objectContaining({ title: 'عواصم' }),
      { asAdmin: true },
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'admin-1',
        action: 'admin.quiz.create',
      }),
    );
  });

  it('edits a player’s draft as its author, keeping the author', async () => {
    await svc.saveDraft('admin-1', 'q1', { title: 'fixed' });
    expect(quizzes.updateDraft).toHaveBeenCalledWith('player-1', 'q1', {
      title: 'fixed',
    });
  });

  it('refuses to edit a catalogue quiz, which the seed would overwrite', async () => {
    prisma.quiz.findUnique.mockResolvedValue(
      quiz({ tags: ['catalog:capitals-1'], status: 'LAB' }),
    );
    const err = await svc
      .saveDraft('admin-1', 'q1', { title: 'x' })
      .catch((e: unknown) => e);
    expect((err as HttpException).getStatus()).toBe(409);
    expect((err as HttpException).getResponse()).toMatchObject({
      code: 'CATALOG_QUIZ_READONLY',
    });
    expect(quizzes.updateDraft).not.toHaveBeenCalled();
  });

  it('says a catalogue draft is read-only and checks a party pack', async () => {
    prisma.quiz.findUnique.mockResolvedValue(quiz({ tags: ['catalog:c1'] }));
    quizzes.getDraft.mockResolvedValue({
      tags: ['party'],
      difficulty: 'MEDIUM',
      doc: { format: 'CLASSIC', settings: { layout: 'list' }, items: [] },
      problems: [],
    });
    const draft = await svc.draft('q1');
    expect(draft).toMatchObject({ readOnly: true, catalogSlug: 'c1' });
    expect(draft.partyProblems.join(' ')).toContain('paged');
  });

  it('sets a cover only from a ready picture', async () => {
    prisma.mediaAsset.findUnique.mockResolvedValue({
      kind: 'AUDIO',
      status: 'READY',
    });
    const err = await svc
      .saveDraft('admin-1', 'q1', { coverMediaId: 'a1' })
      .catch((e: unknown) => e);
    expect((err as HttpException).getStatus()).toBe(400);
    prisma.mediaAsset.findUnique.mockResolvedValue({
      kind: 'IMAGE',
      status: 'READY',
    });
    await svc.saveDraft('admin-1', 'q1', { coverMediaId: 'a1' });
    expect(prisma.quiz.update).toHaveBeenCalledWith({
      where: { id: 'q1' },
      data: { coverMediaId: 'a1' },
    });
  });

  it('publishes a pack that waited for review and tells its author', async () => {
    const out = await svc.publish('admin-1', 'q1', 'LAB');
    expect(quizzes.publishAsAdmin).toHaveBeenCalledWith('q1', 'LAB');
    expect(curation.announceDecision).toHaveBeenCalledWith('q1', {
      status: 'LAB',
    });
    expect(out).toEqual({ id: 'q1', status: 'LAB', publishedVersion: 2 });
  });

  it('publishes as a pick by listing it, then picking it once', async () => {
    quizzes.publishAsAdmin.mockResolvedValue({
      id: 'q1',
      previousStatus: 'DRAFT',
      status: 'LAB',
      publishedVersion: 1,
    });
    const out = await svc.publish('admin-1', 'q1', 'FEATURED');
    expect(quizzes.publishAsAdmin).toHaveBeenCalledWith('q1', 'LAB');
    expect(curation.pick).toHaveBeenCalledWith('admin-1', 'q1', {
      type: 'FEATURED',
    });
    expect(curation.announceDecision).not.toHaveBeenCalled();
    expect(out.status).toBe('FEATURED');

    curation.pick.mockClear();
    prisma.pick.count.mockResolvedValue(1);
    await svc.addPick('admin-1', 'q1', 'FEATURED');
    expect(curation.pick).not.toHaveBeenCalled();
  });
});
