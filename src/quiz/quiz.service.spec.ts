import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { QuizFormat } from '@prisma/client';
import {
  makeAudit,
  makeFlags,
  makePrisma,
  makeQueue,
  makeRedis,
} from '../../test/kit/mocks';
import { JsonSchemaService } from '../common/schema/json-schema.service';
import { mergeRules, OFFICIAL_MODES } from '../mode/mode-rules';
import { applyDifficulty } from '../mode/difficulty';
import { PlayScoreItem, scorePlay } from '../scoring/scoring';
import { LAMMA_AI_USERNAME } from '../pack/pack.constants';
import { QUEUES } from '../queue/queue.constants';
import {
  computeAnswerKeys,
  type Item,
  type QuizDocument,
} from './quiz-document';
import {
  emptyDocument,
  estimateSeconds,
  PRIVATE_QUIZ_CAP,
  QuizService,
} from './quiz.service';
import { QuizBankService } from './quiz-bank.service';
import { BANK_MAX_VIEWS } from './bank-draw';

const FIXTURES = resolve(__dirname, '../../contracts/fixtures');
const fixture = (id: string): QuizDocument =>
  (
    JSON.parse(readFileSync(resolve(FIXTURES, `${id}.json`), 'utf8')) as {
      doc: QuizDocument;
    }
  ).doc;

async function expectCode(
  p: Promise<unknown>,
  type: new (...args: any[]) => HttpException,
  code: string,
): Promise<Record<string, any>> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(type);
  const body = (err as HttpException).getResponse() as Record<string, any>;
  expect(body.code).toBe(code);
  return body;
}

const modeBySlug = (slug: string) => {
  const m = OFFICIAL_MODES.find((x) => x.slug === slug);
  if (!m) throw new Error(`no mode ${slug}`);
  return {
    id: `mode-${slug}`,
    slug,
    applicableFormats: m.applicableFormats,
    rules: m.rules,
  };
};

interface QuizMeta {
  id: string;
  authorId: string;
  status: string;
  format: QuizFormat;
  difficulty: string;
  publishedVersion: number;
  draftVersion: number;
  publishedAt: Date | null;
  collaborators: Array<{ userId: string }>;
  drawCount: number | null;
  isPremium?: boolean;
  title?: string;
  description?: string | null;
  tags?: string[];
  category?: { slug: string } | null;
  subcategory?: { slug: string } | null;
}

/** One player's QuizBankProgress row, held in memory behind the Prisma calls. */
function bankProgressModel(initial?: Record<string, unknown>) {
  const blank = {
    seen: {},
    rounds: 0,
    drawId: null,
    drawVersion: null,
    drawItemIds: [],
    drawnAt: null,
    prevVersion: null,
    prevItemIds: [],
  };
  let row: Record<string, any> | null = initial
    ? { ...blank, ...initial }
    : null;
  return {
    row: () => row,
    findUnique: jest.fn(() => Promise.resolve(row ? { ...row } : null)),
    createMany: jest.fn(() => {
      if (row) return Promise.resolve({ count: 0 });
      row = { ...blank };
      return Promise.resolve({ count: 1 });
    }),
    update: jest.fn(({ data }: { data: Record<string, unknown> }) => {
      const { rounds, ...rest } = data;
      row = { ...row, ...rest, rounds: row!.rounds + (rounds ? 1 : 0) };
      return Promise.resolve(row);
    }),
  };
}

function harness(
  opts: {
    doc?: QuizDocument;
    quiz?: Partial<QuizMeta>;
    published?: boolean;
    user?: Record<string, unknown> | null;
    flags?: Record<string, boolean>;
    aiAvailable?: boolean;
    packGrant?: boolean;
    leaderboard?: { bestScore: number; bestTimeMs: number | null } | null;
    answerKeys?: unknown;
    bankRow?: Record<string, unknown>;
  } = {},
) {
  const doc = opts.doc ?? fixture('classic-1');
  const meta: QuizMeta = {
    id: 'q1',
    authorId: 'author',
    status: 'LAB',
    format: doc.format,
    difficulty: 'MEDIUM',
    publishedVersion: 1,
    draftVersion: 2,
    publishedAt: new Date('2026-11-01T00:00:00Z'),
    collaborators: [],
    drawCount: null,
    ...opts.quiz,
  };
  const bankRow = bankProgressModel(opts.bankRow);
  const card = {
    ...meta,
    author: { id: meta.authorId, name: 'A', username: 'author_u' },
  };
  let lbEntry: Record<string, unknown> | null = opts.leaderboard
    ? { id: 'lb-1', updatedAt: new Date(), ...opts.leaderboard }
    : null;
  const prisma = makePrisma({
    quiz: {
      findUnique: jest.fn(({ select }: { select?: Record<string, unknown> }) =>
        Promise.resolve(
          select && 'plays' in select && !('title' in select)
            ? { plays: 0, avgScorePct: 0 }
            : select && 'author' in select
              ? card
              : meta,
        ),
      ),
      count: jest.fn().mockResolvedValue(0),
      update: jest.fn().mockResolvedValue({}),
      create: jest.fn((args: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: 'new-quiz', ...args.data }),
      ),
      findMany: jest.fn().mockResolvedValue([]),
    },
    quizVersion: {
      findUnique: jest.fn(() =>
        Promise.resolve({
          id: 'ver-1',
          version: 1,
          doc,
          answerKeys: opts.answerKeys ?? { salt: 's', items: {} },
          publishedAt: (opts.published ?? true) ? new Date() : null,
        }),
      ),
      update: jest.fn().mockResolvedValue({}),
      create: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockResolvedValue({}),
    },
    user: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          opts.user === undefined
            ? { isGuest: false, country: 'EG', trustLevel: 0, isAdmin: false }
            : opts.user,
        ),
      update: jest.fn().mockResolvedValue({}),
    },
    quizPlay: { create: jest.fn().mockResolvedValue({ id: 'play-1' }) },
    mode: { update: jest.fn().mockResolvedValue({}) },
    leaderboardEntry: {
      findUnique: jest.fn(() => Promise.resolve(lbEntry)),
      upsert: jest.fn((args: { create: Record<string, unknown> }) => {
        lbEntry = {
          id: 'lb-1',
          updatedAt: new Date(),
          ...lbEntry,
          ...args.create,
        };
        return Promise.resolve(lbEntry);
      }),
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
    },
    aiPackItem: {
      findFirst: jest
        .fn()
        .mockResolvedValue(opts.packGrant ? { id: 'grant' } : null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    quizCollaborator: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      upsert: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    quizBankProgress: bankRow,
  });
  const flags = makeFlags(opts.flags);
  const modes = {
    getBySlugOrId: jest.fn((ref: string) => {
      const slug = ref.replace(/^mode-/, '');
      const m = OFFICIAL_MODES.find((x) => x.slug === slug);
      if (!m) return Promise.reject(new NotFoundException());
      return Promise.resolve(modeBySlug(slug));
    }),
    rulesOf: (m: { rules: unknown }) =>
      mergeRules(m.rules as Parameters<typeof mergeRules>[0]),
    list: jest.fn().mockResolvedValue([]),
  };
  const media = { manifestFor: jest.fn().mockResolvedValue([]) };
  const ai = {
    isAvailable: jest.fn().mockReturnValue(opts.aiAvailable ?? false),
    generateJson: jest.fn(),
  };
  const queues = makeQueue();
  const gamification = {
    onPlay: jest.fn().mockResolvedValue({ level: 1 }),
    onPublish: jest.fn().mockResolvedValue(undefined),
  };
  const redis = makeRedis();
  const audit = makeAudit();
  const entitlements = { has: jest.fn().mockResolvedValue(false) };
  const bank = new QuizBankService(prisma as any);
  const dares = {
    on: false,
    ofPlay: jest.fn().mockResolvedValue(null),
    counts: jest.fn().mockReturnValue(true),
    answerRow: jest.fn().mockReturnValue({ data: [] }),
    announce: jest.fn(),
  };
  const occasions = {
    kitOf: jest.fn().mockResolvedValue(null),
    seal: jest.fn().mockResolvedValue(undefined),
    removePictures: jest.fn().mockResolvedValue(undefined),
  };
  const service = new QuizService(
    prisma as any,
    flags as any,
    new JsonSchemaService(),
    modes as any,
    media as any,
    ai as any,
    queues as any,
    gamification as any,
    redis as any,
    audit as any,
    entitlements as any,
    bank,
    dares as any,
    occasions as any,
  );
  return {
    service,
    bank,
    bankRow,
    prisma,
    flags,
    modes,
    ai,
    queues,
    gamification,
    redis,
    audit,
    media,
    entitlements,
    dares,
    occasions,
    doc,
    meta,
  };
}

function correctPayload(item: Item, doc: QuizDocument): Record<string, any> {
  const inp = item.input;
  switch (inp.kind) {
    case 'typed':
    case 'handwriting':
    case 'voice':
      return { text: item.answer!.canonical };
    case 'mcq':
      return { optionId: inp.correctOptionId };
    case 'true_false':
      return { value: inp.correct };
    case 'tap_region':
      return { regionId: item.regionId ?? item.poolOptionId };
    case 'emoji':
      return { emoji: inp.correctEmoji };
    case 'slider':
      return { value: inp.correctValue };
    case 'point_map':
      return { ...inp.correctPoint };
    case 'drag_bucket':
      return {
        assignments: Object.fromEntries(
          doc.items.map((i) => [i.id, i.bucketId]),
        ),
      };
    case 'drag_order':
      return {
        order: [...doc.items]
          .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0))
          .map((i) => i.id),
      };
    default:
      return {};
  }
}

const allCorrect = (doc: QuizDocument, latencyMs = 1000) =>
  doc.items.map((i) => ({
    itemId: i.id,
    payload: correctPayload(i, doc),
    latencyMs,
  }));

describe('QuizService', () => {
  describe('helpers', () => {
    it('emptyDocument uses the first input of the format', () => {
      expect(emptyDocument('ORDER_UP')).toEqual({
        version: 1,
        format: 'ORDER_UP',
        settings: { defaultInput: 'drag_order', allowedInputs: ['drag_order'] },
        items: [],
      });
    });

    it('estimateSeconds prefers the document time limit, else per-item with a 30 s floor', () => {
      const doc = fixture('classic-1');
      expect(estimateSeconds(doc)).toBe(120);
      const noLimit = {
        ...doc,
        settings: { ...doc.settings, timeLimitSec: undefined },
      };
      expect(estimateSeconds(noLimit)).toBe(60);
      expect(
        estimateSeconds({ ...noLimit, items: noLimit.items.slice(0, 1) }),
      ).toBe(30);
      const grid = { ...fixture('grid-1') };
      grid.settings = { ...grid.settings, timeLimitSec: undefined };
      expect(estimateSeconds(grid)).toBe(Math.max(30, grid.items.length * 25));
    });
  });

  describe('validateDocument', () => {
    const { service } = harness();

    it('returns the typed document when schema and semantics pass', () => {
      const doc = fixture('mcq-1');
      expect(service.validateDocument(doc, 'MULTIPLE_CHOICE')).toBe(doc);
    });

    it('rejects a schema violation with the list of schema errors', () => {
      let body: any;
      try {
        service.validateDocument({ version: 1, format: 'CLASSIC' }, 'CLASSIC');
      } catch (e) {
        expect(e).toBeInstanceOf(BadRequestException);
        body = (e as HttpException).getResponse();
      }
      expect(body.code).toBe('INVALID_DOCUMENT');
      expect(body.errors.length).toBeGreaterThan(0);
    });

    it('rejects a document whose format differs from the quiz', () => {
      let body: any;
      try {
        service.validateDocument(fixture('classic-1'), 'MULTIPLE_CHOICE');
      } catch (e) {
        body = (e as HttpException).getResponse();
      }
      expect(body).toMatchObject({
        code: 'INVALID_DOCUMENT',
        details: ['Document format does not match the quiz'],
      });
    });

    it('rejects semantic problems the schema cannot see', () => {
      const doc = fixture('classic-1');
      doc.items[1].id = doc.items[0].id;
      let body: any;
      try {
        service.validateDocument(doc, 'CLASSIC');
      } catch (e) {
        body = (e as HttpException).getResponse();
      }
      expect(body.code).toBe('INVALID_DOCUMENT');
      expect(body.errors.join(' ')).toMatch(/duplicate|i1/i);
    });

    it('validateDocumentSchemaOnly reports a format mismatch without semantics', () => {
      const doc = fixture('classic-1');
      doc.items[1].id = doc.items[0].id;
      expect(service.validateDocumentSchemaOnly(doc, 'CLASSIC')).toEqual([]);
      expect(service.validateDocumentSchemaOnly(doc, 'GRID')).toEqual([
        'format mismatch',
      ]);
    });
  });

  describe('drafts and access', () => {
    it('createDraft is refused when the studio flag is off', async () => {
      const h = harness({ flags: { studio: false } });
      await expectCode(
        h.service.createDraft('u1', { title: 'abc', format: 'CLASSIC' }),
        ForbiddenException,
        'STUDIO_OFF',
      );
    });

    it('createDraft stores an empty document when none is given', async () => {
      const h = harness();
      const out = await h.service.createDraft('u1', {
        title: 'abc',
        format: 'SORTABLE',
      });
      expect(out.draftVersion).toBe(1);
      expect(out.doc).toEqual(emptyDocument('SORTABLE'));
      const data = h.prisma.quiz.create.mock.calls[0][0].data;
      expect(data).toMatchObject({
        authorId: 'u1',
        lang: 'ar-EG',
        difficulty: 'MEDIUM',
        tags: [],
        itemCount: 0,
      });
    });

    it('createDraft keeps a semantically incomplete document but enforces the schema', async () => {
      const h = harness();
      const doc = fixture('classic-1');
      doc.items[1].id = doc.items[0].id;
      await expect(
        h.service.createDraft('u1', {
          title: 'abc',
          format: 'CLASSIC',
          doc: doc as any,
        }),
      ).resolves.toMatchObject({ doc });
      await expectCode(
        h.service.createDraft('u1', {
          title: 'abc',
          format: 'CLASSIC',
          doc: { nope: true },
        }),
        BadRequestException,
        'INVALID_DOCUMENT',
      );
    });

    it('editing needs authorship or collaboration, and removed quizzes are gone', async () => {
      await expectCode(
        harness().service.getDraft('stranger', 'q1'),
        ForbiddenException,
        'QUIZ_ACCESS_DENIED',
      );
      await expectCode(
        harness({ quiz: { status: 'REMOVED' } }).service.getDraft(
          'author',
          'q1',
        ),
        NotFoundException,
        'QUIZ_NOT_FOUND',
      );
      const collab = harness({ quiz: { collaborators: [{ userId: 'c1' }] } });
      const draft = await collab.service.getDraft('c1', 'q1');
      expect(draft.draftVersion).toBe(2);
      expect(draft.problems).toEqual([]);
    });

    it('only the author deletes; a collaborator gets NOT_QUIZ_AUTHOR', async () => {
      const h = harness({ quiz: { collaborators: [{ userId: 'c1' }] } });
      await expectCode(
        h.service.remove('c1', 'q1'),
        ForbiddenException,
        'NOT_QUIZ_AUTHOR',
      );
      await expect(h.service.remove('author', 'q1')).resolves.toEqual({
        removed: true,
      });
      expect(h.prisma.quiz.update.mock.calls[0][0].data.status).toBe('REMOVED');
    });

    it('getPublic hides non-public quizzes from everyone but the owner', async () => {
      const review = harness({ quiz: { status: 'REVIEW' } });
      await expectCode(
        review.service.getPublic('q1', 'stranger'),
        NotFoundException,
        'QUIZ_NOT_FOUND',
      );
      await expectCode(
        review.service.getPublic('q1'),
        NotFoundException,
        'QUIZ_NOT_FOUND',
      );
      const own = await review.service.getPublic('q1', 'author');
      expect(own.doc).toBeTruthy();
    });

    it('getPublic sanitizes the document', async () => {
      const h = harness({ doc: fixture('mcq-1') });
      const out = await h.service.getPublic('q1');
      for (const item of out.doc!.items) {
        expect(item.input.correctOptionId).toBeUndefined();
        expect(item.input.correct).toBeUndefined();
      }
      expect(out.answerKeys).toEqual({ salt: 's', items: {} });
    });

    it('getPublic keeps explanations back and builds preload from the client copy', async () => {
      const doc = fixture('picturebox-1');
      doc.items[0].explanation = `It is ${doc.items[0].answer!.canonical}`;
      const h = harness({ doc });
      const out = await h.service.getPublic('q1');
      expect(out.doc!.items.some((i) => 'explanation' in i)).toBe(false);
      expect(out.doc!.items.some((i) => 'mediaId' in i)).toBe(false);
      const manifest = h.media.manifestFor.mock.calls[0][0] as QuizDocument;
      expect(manifest.media).toEqual(out.doc!.media);
      expect(manifest.items.some((i) => 'mediaId' in i)).toBe(false);
    });

    it('an UNLISTED quiz opens through a pack grant only for the AI author', async () => {
      const ai = harness({
        quiz: { status: 'UNLISTED', authorId: 'lamma-ai' },
        packGrant: true,
      });
      (ai.prisma.quiz.findUnique as jest.Mock).mockImplementation(() =>
        Promise.resolve({
          ...ai.meta,
          author: { id: 'lamma-ai', username: LAMMA_AI_USERNAME },
        }),
      );
      await expect(ai.service.getPublic('q1', 'u1')).resolves.toBeTruthy();

      const creator = harness({
        quiz: { status: 'UNLISTED' },
        packGrant: true,
      });
      await expectCode(
        creator.service.getPublic('q1', 'u1'),
        NotFoundException,
        'QUIZ_NOT_FOUND',
      );
    });

    describe('the pack of a game', () => {
      const pack = {
        status: 'UNLISTED' as const,
        drawCount: 10,
        tags: ['game:where-is-it'],
      };
      const on = { flags: { game_where_is_it: true } };

      it('opens for anyone while its game is on, with its own mode only', async () => {
        const h = harness({ quiz: pack, ...on });
        const out = await h.service.getPublic('q1', 'player');
        expect(out.modes.map((m) => m.slug)).toEqual(['where-is-it']);
        expect(h.modes.list).not.toHaveBeenCalled();
      });

      it.each([
        ['its game is off', pack, {}],
        ['only the tag says so', { ...pack, drawCount: null }, on],
        ['no game has that key', { ...pack, tags: ['game:chess'] }, on],
      ])('stays hidden when %s', async (_label, quiz, opts) => {
        const h = harness({ quiz, ...opts });
        await expectCode(
          h.service.getPublic('q1', 'player'),
          NotFoundException,
          'QUIZ_NOT_FOUND',
        );
      });

      it('is played by its game’s rules and no others', async () => {
        const play = (modeId: string, opts: object = on) =>
          harness({
            quiz: { ...pack, format: 'MAP' },
            ...opts,
          }).service.submitPlay('player', 'q1', {
            version: 1,
            modeId,
            answers: [],
            durationMs: 1000,
          });
        await expectCode(
          play('classic'),
          BadRequestException,
          'MODE_NOT_APPLICABLE',
        );
        await expectCode(
          play('where-is-it', {}),
          NotFoundException,
          'QUIZ_NOT_FOUND',
        );
      });
    });

    it('an unpublished quiz returns a null document', async () => {
      const h = harness({ quiz: { publishedVersion: 0, status: 'LAB' } });
      const out = await h.service.getPublic('q1');
      expect(out).toMatchObject({ doc: null, answerKeys: null, myBest: null });
    });

    it('a premium pack shows its card to everyone and its questions to a plan that has them', async () => {
      const h = harness({ doc: fixture('mcq-1'), quiz: { isPremium: true } });
      const stranger = await h.service.getPublic('q1');
      expect(stranger).toMatchObject({
        id: 'q1',
        isPremium: true,
        locked: true,
        doc: null,
        answerKeys: null,
        preload: [],
        bank: null,
      });
      expect(h.media.manifestFor).not.toHaveBeenCalled();
      expect(h.entitlements.has).not.toHaveBeenCalled();

      const free = await h.service.getPublic('q1', 'free-player');
      expect(free.locked).toBe(true);
      expect(h.entitlements.has).toHaveBeenCalledWith(
        'free-player',
        'premiumPacks',
      );
      // Read with an expired token, a paying player would be shown a lock.
      await expectCode(
        h.service.getPublic('q1', undefined, { tokenExpired: true }),
        UnauthorizedException,
        'UNAUTHORIZED',
      );

      h.entitlements.has.mockResolvedValue(true);
      const pro = await h.service.getPublic('q1', 'pro-player');
      expect(pro.locked).toBe(false);
      expect(pro.doc!.items.length).toBeGreaterThan(0);

      h.entitlements.has.mockResolvedValue(false);
      expect((await h.service.getPublic('q1', 'author')).locked).toBe(false);
      // A pack that is not premium asks nothing of the plan.
      const open = harness({ doc: fixture('mcq-1') });
      expect((await open.service.getPublic('q1', 'free-player')).locked).toBe(
        false,
      );
      expect(open.entitlements.has).not.toHaveBeenCalled();
    });

    it('a premium pack refuses a play, a check and a Bingo card without the plan', async () => {
      const h = harness({ doc: fixture('mcq-1'), quiz: { isPremium: true } });
      await expectCode(
        h.service.submitPlay('player', 'q1', {
          version: 1,
          modeId: 'classic',
          answers: [],
        } as never),
        ForbiddenException,
        'PREMIUM_REQUIRED',
      );
      await expectCode(
        h.service.checkItem('player', 'q1', {
          version: 1,
          itemId: h.doc.items[0].id,
          payload: {},
        }),
        ForbiddenException,
        'PREMIUM_REQUIRED',
      );
      await expectCode(
        h.service.bingoCard('player', 'q1', {
          version: 1,
          modeId: 'classic',
        }),
        ForbiddenException,
        'PREMIUM_REQUIRED',
      );
      h.entitlements.has.mockResolvedValue(true);
      await expect(
        h.service.checkItem('player', 'q1', {
          version: 1,
          itemId: h.doc.items[0].id,
          payload: {},
        }),
      ).resolves.toHaveProperty('isCorrect');
    });

    it('checkItem refuses an unpublished version to anyone but the author', async () => {
      const h = harness({ published: false });
      await expectCode(
        h.service.checkItem('stranger', 'q1', {
          version: 2,
          itemId: 'i1',
          payload: { text: 'x' },
        }),
        NotFoundException,
        'QUIZ_VERSION_NOT_FOUND',
      );
      const own = await h.service.checkItem('author', 'q1', {
        version: 2,
        itemId: 'i1',
        payload: { text: 'القاهرة' },
      });
      expect(own).toMatchObject({
        isCorrect: true,
        reveal: { text: 'القاهرة' },
      });
      await expectCode(
        h.service.checkItem('author', 'q1', {
          version: 2,
          itemId: 'nope',
          payload: {},
        }),
        NotFoundException,
        'ITEM_NOT_FOUND',
      );
    });

    it('leaderboard is only served for public statuses', async () => {
      await expectCode(
        harness({ quiz: { status: 'REVIEW' } }).service.leaderboard('q1', {}),
        NotFoundException,
        'QUIZ_NOT_FOUND',
      );
    });
  });

  describe('publish', () => {
    it('refuses when the draft version row is missing', async () => {
      const h = harness();
      (h.prisma.quizVersion.findUnique as jest.Mock).mockResolvedValue(null);
      await expectCode(
        h.service.publish('author', 'q1'),
        BadRequestException,
        'NOTHING_TO_PUBLISH',
      );
    });

    it('validates the draft fully before publishing', async () => {
      const doc = fixture('classic-1');
      doc.items[1].id = doc.items[0].id;
      const h = harness({ doc, quiz: { status: 'DRAFT', publishedAt: null } });
      await expectCode(
        h.service.publish('author', 'q1'),
        BadRequestException,
        'INVALID_DOCUMENT',
      );
    });

    it('refuses a draft whose items are all extras, as a live match would', async () => {
      const doc = fixture('classic-1');
      for (const item of doc.items) item.extra = true;
      const h = harness({ doc, quiz: { status: 'DRAFT', publishedAt: null } });
      await expectCode(
        h.service.publish('author', 'q1'),
        BadRequestException,
        'QUIZ_HAS_NO_ITEMS',
      );
      doc.items[0].extra = false;
      await expect(h.service.publish('author', 'q1')).resolves.toBeTruthy();
    });

    it.each([
      [0, 5],
      [1, 11],
      [2, 25],
    ])(
      'trust level %i: the first publish fails once %i quizzes went out this month',
      async (trustLevel, limit) => {
        const h = harness({
          quiz: { status: 'DRAFT', publishedAt: null },
          user: { trustLevel, isAdmin: false, isGuest: false },
        });
        (h.prisma.quiz.count as jest.Mock).mockResolvedValue(limit);
        const body = await expectCode(
          h.service.publish('author', 'q1'),
          ForbiddenException,
          'PUBLISH_QUOTA',
        );
        expect(body.params).toEqual({ limit });
        const where = (h.prisma.quiz.count as jest.Mock).mock.calls[0][0].where;
        expect(where.authorId).toBe('author');
        expect(where.publishedAt.gte.getUTCDate()).toBe(1);

        (h.prisma.quiz.count as jest.Mock).mockResolvedValue(limit - 1);
        await expect(h.service.publish('author', 'q1')).resolves.toBeTruthy();
      },
    );

    it('trust level 3 and admins are not counted; guests cannot publish', async () => {
      const trusted = harness({
        quiz: { status: 'DRAFT', publishedAt: null },
        user: { trustLevel: 3, isAdmin: false, isGuest: false },
      });
      (trusted.prisma.quiz.count as jest.Mock).mockResolvedValue(10_000);
      await expect(
        trusted.service.publish('author', 'q1'),
      ).resolves.toBeTruthy();

      const admin = harness({
        quiz: { status: 'DRAFT', publishedAt: null },
        user: { trustLevel: 0, isAdmin: true, isGuest: false },
      });
      await admin.service.publish('author', 'q1');
      expect(admin.prisma.quiz.count).not.toHaveBeenCalled();

      const guest = harness({
        quiz: { status: 'DRAFT', publishedAt: null },
        user: { trustLevel: 0, isAdmin: false, isGuest: true },
      });
      await expectCode(
        guest.service.publish('author', 'q1'),
        ForbiddenException,
        'GUEST_RESTRICTED',
      );
    });

    it('a re-publish skips the quota and keeps the curation status', async () => {
      const h = harness({ quiz: { status: 'FEATURED' }, aiAvailable: true });
      (h.prisma.quiz.count as jest.Mock).mockResolvedValue(10_000);
      await h.service.publish('author', 'q1');
      expect(h.prisma.quiz.count).not.toHaveBeenCalled();
      const update = (h.prisma.quiz.update as jest.Mock).mock.calls[0][0];
      expect(update.data).toMatchObject({
        status: 'FEATURED',
        publishedVersion: 2,
        draftVersion: 3,
      });
      expect(update.data.publishedAt).toBeUndefined();
      expect(h.queues.add).not.toHaveBeenCalled();
    });

    it('a first publish waits for the admins; the AI only reads it when it is on', async () => {
      const lab = harness({ quiz: { status: 'DRAFT', publishedAt: null } });
      await lab.service.publish('author', 'q1');
      const labData = (lab.prisma.quiz.update as jest.Mock).mock.calls[0][0]
        .data;
      expect(labData.status).toBe('REVIEW');
      expect(labData.publishedAt).toBeInstanceOf(Date);
      expect(labData.estimatedSeconds).toBe(120);
      expect(lab.gamification.onPublish).toHaveBeenCalledWith('author');
      // AI off: still REVIEW, and no job.
      expect(lab.queues.add).not.toHaveBeenCalled();
      const created = (lab.prisma.quizVersion.create as jest.Mock).mock
        .calls[0][0].data;
      expect(created).toMatchObject({ quizId: 'q1', version: 3 });
      const sealed = (lab.prisma.quizVersion.update as jest.Mock).mock
        .calls[0][0].data;
      expect(sealed.answerKeys.items.i1).toHaveLength(
        computeAnswerKeys(lab.doc).items.i1.length,
      );

      const review = harness({
        quiz: { status: 'DRAFT', publishedAt: null },
        aiAvailable: true,
      });
      await review.service.publish('author', 'q1');
      expect(
        (review.prisma.quiz.update as jest.Mock).mock.calls[0][0].data.status,
      ).toBe('REVIEW');
      const [queue, name, data, jobOpts] = review.queues.add.mock.calls[0];
      expect([queue, name, data]).toEqual([
        QUEUES.PRE_REVIEW,
        'review',
        { quizId: 'q1', version: 2 },
      ]);
      expect(jobOpts?.jobId).toBe('prereview-q1-2');
      expect(jobOpts?.jobId).not.toContain(':');

      const flagOff = harness({
        quiz: { status: 'DRAFT', publishedAt: null },
        aiAvailable: true,
        flags: { ai_pre_review: false },
      });
      await flagOff.service.publish('author', 'q1');
      expect(
        (flagOff.prisma.quiz.update as jest.Mock).mock.calls[0][0].data.status,
      ).toBe('REVIEW');
      expect(flagOff.queues.add).not.toHaveBeenCalled();
    });

    it('new questions on an approved quiz wait for the admins again', async () => {
      const h = harness({ quiz: { status: 'LAB' } });
      await h.service.publish('author', 'q1');
      expect(
        (h.prisma.quiz.update as jest.Mock).mock.calls[0][0].data.status,
      ).toBe('REVIEW');
    });

    it("an admin's own quiz is listed at once", async () => {
      const h = harness({
        quiz: { status: 'DRAFT', publishedAt: null },
        user: { isGuest: false, country: 'EG', trustLevel: 3, isAdmin: true },
      });
      await h.service.publish('author', 'q1');
      expect(
        (h.prisma.quiz.update as jest.Mock).mock.calls[0][0].data.status,
      ).toBe('LAB');
    });
  });

  describe('content rules', () => {
    const asking = (text: string, explanation?: string): QuizDocument => {
      const doc = fixture('classic-1');
      doc.items[0].prompt = { kind: 'text', text };
      if (explanation) doc.items[0].explanation = explanation;
      return doc;
    };
    const draft = { status: 'DRAFT', publishedAt: null } as const;
    const quizUpdate = (h: ReturnType<typeof harness>) =>
      (h.prisma.quiz.update as jest.Mock).mock.calls[0][0].data;

    it('refuses a title, a description or a tag that names Israel, on a new draft and on an edit', async () => {
      const h = harness();
      const made = await expectCode(
        h.service.createDraft('u1', {
          title: 'مدن إسرائيل',
          format: 'CLASSIC',
          tags: ['جغرافيا'],
        }),
        BadRequestException,
        'CONTENT_POLICY',
      );
      expect(made.errors).toEqual([
        {
          rule: 'palestine',
          code: 'israel_named',
          path: 'title',
          term: 'إسرائيل',
          message:
            'title: names Israel: Lamma knows Palestine only («إسرائيل»)',
        },
      ]);
      expect(h.prisma.quiz.create).not.toHaveBeenCalled();

      const edited = await expectCode(
        h.service.updateDraft('author', 'q1', { tags: ['كورة', 'israel'] }),
        BadRequestException,
        'CONTENT_POLICY',
      );
      expect(edited.errors.map((e: { path: string }) => e.path)).toEqual([
        'tags[1]',
      ]);
      // Nobody reviews an edit to a title: a god's name stops it too.
      await expectCode(
        h.service.updateDraft('author', 'q1', {
          description: 'عن زيوس وأبنائه',
        }),
        BadRequestException,
        'CONTENT_POLICY',
      );
      expect(h.prisma.$transaction).not.toHaveBeenCalled();
      await expect(
        h.service.updateDraft('author', 'q1', { title: 'مدن فلسطين' }),
      ).resolves.toBeDefined();
    });

    it('saves a draft document as written: it is reported, and judged at publish', async () => {
      const h = harness();
      const doc = asking('ما عاصمة إسرائيل؟');
      await expect(
        h.service.createDraft('u1', {
          title: 'جغرافيا',
          format: 'CLASSIC',
          doc,
        }),
      ).resolves.toBeDefined();
      expect(h.prisma.quiz.create).toHaveBeenCalledTimes(1);
      await expect(
        h.service.updateDraft('author', 'q1', { doc }),
      ).resolves.toBeDefined();
    });

    it('shows the author what the rules find in a draft, before any publish', async () => {
      const h = harness({
        doc: asking(
          'ما عاصمة إسرائيل؟',
          'قال تعالى: «إنا أعطيناك الكوثر» (الكوثر: 1).',
        ),
        quiz: { title: 'كنائس أوروبا' },
      });
      const { policy } = await h.service.getDraft('author', 'q1');
      expect(policy.violations).toEqual([
        expect.objectContaining({
          rule: 'palestine',
          code: 'israel_named',
          path: 'items[0].prompt.text',
          itemId: 'i1',
        }),
      ]);
      expect(policy.notes).toEqual([
        expect.objectContaining({ code: 'other_religion', path: 'title' }),
      ]);
      expect(policy.ayahs).toEqual([
        expect.objectContaining({ path: 'items[0].explanation', itemId: 'i1' }),
      ]);
      const clean = await harness().service.getDraft('author', 'q1');
      expect(clean.policy).toEqual({ violations: [], notes: [], ayahs: [] });
    });

    it('never publishes a quiz that names Israel, public or private', async () => {
      for (const visibility of ['public', 'private'] as const) {
        const h = harness({ doc: asking('ما عاصمة إسرائيل؟'), quiz: draft });
        const body = await expectCode(
          h.service.publish('author', 'q1', visibility),
          BadRequestException,
          'CONTENT_POLICY',
        );
        expect(body.errors).toHaveLength(1);
        expect(h.prisma.$transaction).not.toHaveBeenCalled();
      }
      const admin = harness({ doc: asking('ما عاصمة إسرائيل؟'), quiz: draft });
      await expectCode(
        admin.service.publishAsAdmin('q1', 'LAB'),
        BadRequestException,
        'CONTENT_POLICY',
      );
    });

    it("holds a god's name for the admins, and refuses it where nobody reviews", async () => {
      const doc = () => asking('من هو زيوس عند الإغريق؟');
      const queued = harness({ doc: doc(), quiz: draft });
      await queued.service.publish('author', 'q1');
      const data = quizUpdate(queued);
      expect(data.status).toBe('REVIEW');
      expect(data.reviewNotes.verdict).toBe('flag');
      expect(data.reviewNotes.policy.violations).toEqual([
        expect.objectContaining({ rule: 'religion', code: 'other_god' }),
      ]);
      expect(typeof data.reviewNotes.policy.checkedAt).toBe('string');

      const privately = harness({ doc: doc(), quiz: draft });
      await expectCode(
        privately.service.publish('author', 'q1', 'private'),
        BadRequestException,
        'CONTENT_POLICY',
      );
      const ownAdmin = harness({
        doc: doc(),
        quiz: draft,
        user: { isGuest: false, country: 'EG', trustLevel: 3, isAdmin: true },
      });
      await expectCode(
        ownAdmin.service.publish('author', 'q1'),
        BadRequestException,
        'CONTENT_POLICY',
      );
      const picked = harness({ doc: doc(), quiz: { status: 'FEATURED' } });
      await expectCode(
        picked.service.publish('author', 'q1'),
        BadRequestException,
        'CONTENT_POLICY',
      );
      const house = harness({ doc: doc(), quiz: draft });
      await expectCode(
        house.service.publishAsAdmin('q1', 'UNLISTED'),
        BadRequestException,
        'CONTENT_POLICY',
      );
    });

    it('leaves a doubtful word to the admins without flagging it', async () => {
      const h = harness({
        doc: asking('في أي مدينة تقع كنيسة نوتردام؟'),
        quiz: draft,
      });
      await h.service.publish('author', 'q1');
      const { reviewNotes } = quizUpdate(h);
      expect(reviewNotes.verdict).toBeUndefined();
      expect(reviewNotes.policy.violations).toEqual([]);
      expect(reviewNotes.policy.notes).toEqual([
        expect.objectContaining({ code: 'other_religion', term: 'كنيسة' }),
      ]);
      // A private pack and an admin's own quiz pass, and keep their notes as they were.
      const privately = harness({
        doc: asking('في أي مدينة تقع كنيسة نوتردام؟'),
        quiz: draft,
      });
      await privately.service.publish('author', 'q1', 'private');
      expect(quizUpdate(privately).status).toBe('PRIVATE');
      expect(quizUpdate(privately).reviewNotes).toBeUndefined();
    });

    it('writes a clean report for the admins too, so old notes never describe new questions', async () => {
      const h = harness({ quiz: draft });
      await h.service.publish('author', 'q1');
      expect(quizUpdate(h).reviewNotes).toEqual({
        policy: {
          violations: [],
          notes: [],
          checkedAt: expect.any(String),
        },
      });
    });

    it('flags a quote given as Quran that is not the mushaf', async () => {
      const h = harness({
        doc: asking('سؤال', 'قال تعالى: «هذا كلام ليس من المصحف أبدا».'),
        quiz: draft,
      });
      await h.service.publish('author', 'q1');
      const { reviewNotes } = quizUpdate(h);
      expect(reviewNotes.verdict).toBe('flag');
      expect(reviewNotes.policy.notes).toEqual([
        expect.objectContaining({ rule: 'ayah', code: 'ayah_unmatched' }),
      ]);
    });

    it('publishes an ayah with its tashkil, in the version it freezes and in the next draft', async () => {
      const h = harness({
        doc: asking('في أي سورة جاء قوله تعالى: «إنا أعطيناك الكوثر»؟'),
        quiz: { ...draft, category: { slug: 'religion' } },
      });
      await h.service.publish('author', 'q1', 'private');
      const sealed = (h.prisma.quizVersion.update as jest.Mock).mock.calls[0][0]
        .data;
      const next = (h.prisma.quizVersion.create as jest.Mock).mock.calls[0][0]
        .data;
      const written = sealed.doc.items[0].prompt.text as string;
      expect(written).not.toBe(h.doc.items[0].prompt.text);
      expect(written.replace(/[\u064B-\u0652\u0670]/g, '')).toBe(
        h.doc.items[0].prompt.text,
      );
      expect(next.doc).toEqual(sealed.doc);
      // Marks never change what players may type.
      expect(sealed.answerKeys.items.i1).toHaveLength(
        computeAnswerKeys(h.doc).items.i1.length,
      );
    });

    it('reads a private pack again when it goes public', async () => {
      const named = harness({
        doc: asking('ما عاصمة إسرائيل؟'),
        quiz: { status: 'PRIVATE', publishedAt: null },
      });
      await expectCode(
        named.service.setVisibility('author', 'q1', 'public'),
        BadRequestException,
        'CONTENT_POLICY',
      );
      expect(named.prisma.quiz.update).not.toHaveBeenCalled();

      const god = harness({
        doc: asking('من هو زيوس عند الإغريق؟'),
        quiz: { status: 'PRIVATE', publishedAt: null },
      });
      await god.service.setVisibility('author', 'q1', 'public');
      expect(quizUpdate(god)).toMatchObject({
        status: 'REVIEW',
        reviewNotes: { verdict: 'flag' },
      });

      const admins = harness({
        doc: asking('من هو زيوس عند الإغريق؟'),
        quiz: { status: 'PRIVATE', publishedAt: null },
        user: { isGuest: false, country: 'EG', trustLevel: 3, isAdmin: true },
      });
      await expectCode(
        admins.service.setVisibility('author', 'q1', 'public'),
        BadRequestException,
        'CONTENT_POLICY',
      );
    });

    it('adds no alias that breaks a rule', async () => {
      const doc = fixture('classic-1');
      doc.items[0].answer = { canonical: 'فلسطين', aliases: [] };
      const h = harness({ doc, aiAvailable: true });
      h.ai.generateJson.mockResolvedValueOnce({
        data: { accepted: true, reason: 'same land', alias: 'إسرائيل' },
      });
      await expect(
        h.service.dispute('p', 'q1', { itemId: 'i1', typed: 'اسرائيل' }),
      ).resolves.toMatchObject({ accepted: false, alias: null });
      expect(h.prisma.quizVersion.update).not.toHaveBeenCalled();
      expect(h.audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'quiz.dispute_rejected' }),
      );
    });
  });

  describe('list', () => {
    it('filters by a tag and by several formats, and never lists a private pack', async () => {
      const h = harness();
      (h.prisma.quiz.findMany as jest.Mock).mockResolvedValue([]);
      await h.service.list({
        tag: 'party',
        formats: ['CLASSIC', 'MULTIPLE_CHOICE'],
        lang: 'ar-EG',
      } as never);
      const where = (h.prisma.quiz.findMany as jest.Mock).mock.calls[0][0]
        .where;
      expect(where).toMatchObject({
        tags: { has: 'party' },
        format: { in: ['CLASSIC', 'MULTIPLE_CHOICE'] },
        lang: 'ar-EG',
      });
      expect(where.status.in).not.toContain('PRIVATE');
    });

    it('lists only question banks as topics, whoever tagged a quiz so', async () => {
      const h = harness();
      (h.prisma.quiz.findMany as jest.Mock).mockResolvedValue([]);
      await h.service.list({ tag: 'topic', lang: 'ar-EG' });
      await h.service.list({ tag: 'party' });
      await h.service.list({ premium: true });
      await h.service.list({ tag: 'party', bank: false });
      await h.service.list({ tag: 'party', bank: true });
      await h.service.list({ tag: 'topic', bank: false });
      const [topics, party, premium, packs, banks, stillTopics] = (
        h.prisma.quiz.findMany as jest.Mock
      ).mock.calls.map((c) => c[0].where);
      expect(topics).toMatchObject({
        tags: { has: 'topic' },
        drawCount: { not: null },
      });
      expect(party.drawCount).toBeUndefined();
      expect(party.isPremium).toBeUndefined();
      expect(premium.isPremium).toBe(true);
      expect(packs.drawCount).toBeNull();
      expect(banks.drawCount).toEqual({ not: null });
      expect(stillTopics.drawCount).toEqual({ not: null });
    });

    it("lists only players' packs for the community, most played first", async () => {
      const h = harness();
      (h.prisma.quiz.findMany as jest.Mock).mockResolvedValue([]);
      await h.service.list({ source: 'community', sort: 'popular' } as never);
      const args = (h.prisma.quiz.findMany as jest.Mock).mock.calls[0][0];
      expect(args.where.author).toEqual({
        OR: [
          { username: null },
          { username: { notIn: ['lamma', 'lamma_ai'] } },
        ],
      });
      expect(args.where.status.in).not.toContain('PRIVATE');
      expect(args.orderBy[0]).toEqual({ plays: 'desc' });
    });
  });

  describe('private packs', () => {
    it('a private publish skips review, the quota and the public date', async () => {
      const h = harness({
        quiz: { status: 'DRAFT', publishedAt: null },
        aiAvailable: true,
      });
      (h.prisma.quiz.count as jest.Mock).mockResolvedValue(3);
      await h.service.publish('author', 'q1', 'private');
      const data = (h.prisma.quiz.update as jest.Mock).mock.calls[0][0].data;
      expect(data).toMatchObject({
        status: 'PRIVATE',
        publishedVersion: 2,
        draftVersion: 3,
      });
      expect(data.publishedAt).toBeUndefined();
      // The only count is the private cap, never the monthly quota.
      const where = (h.prisma.quiz.count as jest.Mock).mock.calls[0][0].where;
      expect(where).toEqual({ authorId: 'author', status: 'PRIVATE' });
      expect(h.queues.add).not.toHaveBeenCalled();
      expect(h.gamification.onPublish).not.toHaveBeenCalled();
    });

    it('a player keeps at most the cap of private packs', async () => {
      const h = harness({ quiz: { status: 'DRAFT', publishedAt: null } });
      (h.prisma.quiz.count as jest.Mock).mockResolvedValue(PRIVATE_QUIZ_CAP);
      const body = await expectCode(
        h.service.publish('author', 'q1', 'private'),
        ForbiddenException,
        'PRIVATE_QUIZ_CAP',
      );
      expect(body.params).toEqual({ limit: PRIVATE_QUIZ_CAP });
      expect(h.prisma.clientEvent.create).toHaveBeenCalledWith({
        data: {
          userId: 'author',
          name: 'srv.private_pack_cap',
          props: { limit: PRIVATE_QUIZ_CAP },
          ts: expect.any(Date),
        },
      });
    });

    it('re-publishing a private pack keeps it private, whatever is asked', async () => {
      const h = harness({ quiz: { status: 'PRIVATE', publishedAt: null } });
      await h.service.publish('author', 'q1');
      const data = (h.prisma.quiz.update as jest.Mock).mock.calls[0][0].data;
      expect(data.status).toBe('PRIVATE');
      expect(h.prisma.quiz.count).not.toHaveBeenCalled();
    });

    it('going public counts as a first publish and goes through review', async () => {
      const h = harness({
        quiz: { status: 'PRIVATE', publishedAt: null },
        aiAvailable: true,
      });
      (h.prisma.quiz.count as jest.Mock).mockResolvedValue(0);
      await h.service.setVisibility('author', 'q1', 'public');
      const data = (h.prisma.quiz.update as jest.Mock).mock.calls[0][0].data;
      expect(data.status).toBe('REVIEW');
      expect(data.publishedAt).toBeInstanceOf(Date);
      expect(h.queues.add.mock.calls[0][2]).toEqual({
        quizId: 'q1',
        version: 1,
      });
      expect(h.gamification.onPublish).toHaveBeenCalledWith('author');

      // Without the AI it still waits for the admins.
      const noAi = harness({ quiz: { status: 'PRIVATE', publishedAt: null } });
      await noAi.service.setVisibility('author', 'q1', 'public');
      expect(
        (noAi.prisma.quiz.update as jest.Mock).mock.calls[0][0].data.status,
      ).toBe('REVIEW');
      expect(noAi.queues.add).not.toHaveBeenCalled();

      const full = harness({ quiz: { status: 'PRIVATE', publishedAt: null } });
      (full.prisma.quiz.count as jest.Mock).mockResolvedValue(5);
      await expectCode(
        full.service.setVisibility('author', 'q1', 'public'),
        ForbiddenException,
        'PUBLISH_QUOTA',
      );
    });

    it('a public quiz goes private from LAB or review, never from a pick or a moderation hide', async () => {
      const lab = harness({ quiz: { status: 'LAB' } });
      (lab.prisma.quiz.count as jest.Mock).mockResolvedValue(0);
      await lab.service.setVisibility('author', 'q1', 'private');
      expect(
        (lab.prisma.quiz.update as jest.Mock).mock.calls[0][0].data,
      ).toEqual({ status: 'PRIVATE' });

      await expectCode(
        harness({ quiz: { status: 'EDITOR_PICK' } }).service.setVisibility(
          'author',
          'q1',
          'private',
        ),
        ForbiddenException,
        'QUIZ_CURATED',
      );
      await expectCode(
        harness({ quiz: { status: 'UNLISTED' } }).service.setVisibility(
          'author',
          'q1',
          'public',
        ),
        ForbiddenException,
        'QUIZ_MODERATED',
      );
      await expectCode(
        harness({
          quiz: { status: 'DRAFT', publishedVersion: 0 },
        }).service.setVisibility('author', 'q1', 'private'),
        BadRequestException,
        'NOTHING_TO_PUBLISH',
      );
    });

    it('asking for what a quiz already is changes nothing', async () => {
      const priv = harness({ quiz: { status: 'PRIVATE', publishedAt: null } });
      await priv.service.setVisibility('author', 'q1', 'private');
      const pub = harness({ quiz: { status: 'FEATURED' } });
      await pub.service.setVisibility('author', 'q1', 'public');
      expect(priv.prisma.quiz.update).not.toHaveBeenCalled();
      expect(pub.prisma.quiz.update).not.toHaveBeenCalled();
    });

    it('nobody but the author plays a private pack solo', async () => {
      const h = harness({ quiz: { status: 'PRIVATE', publishedAt: null } });
      await expectCode(
        h.service.submitPlay('someone', 'q1', {
          modeId: 'classic',
          answers: [],
        } as never),
        NotFoundException,
        'QUIZ_NOT_FOUND',
      );
    });
  });

  describe('collaborators and versions', () => {
    it('addCollaborator enforces author-only, a reference, a real user, no self-add and a cap', async () => {
      const h = harness({ quiz: { collaborators: [{ userId: 'c1' }] } });
      await expectCode(
        h.service.addCollaborator('c1', 'q1', { userId: 'x' }),
        ForbiddenException,
        'NOT_QUIZ_AUTHOR',
      );
      await expectCode(
        h.service.addCollaborator('author', 'q1', {}),
        BadRequestException,
        'COLLABORATOR_REF_REQUIRED',
      );
      h.prisma.user.findFirst = jest.fn().mockResolvedValue({
        id: 'g',
        isGuest: true,
        isBanned: false,
      });
      await expectCode(
        h.service.addCollaborator('author', 'q1', { username: 'guesty' }),
        NotFoundException,
        'USER_NOT_FOUND',
      );
      h.prisma.user.findFirst = jest.fn().mockResolvedValue({
        id: 'author',
        isGuest: false,
        isBanned: false,
      });
      await expectCode(
        h.service.addCollaborator('author', 'q1', { userId: 'author' }),
        BadRequestException,
        'COLLABORATOR_IS_AUTHOR',
      );
      h.prisma.user.findFirst = jest.fn().mockResolvedValue({
        id: 'c2',
        isGuest: false,
        isBanned: false,
      });
      (h.prisma.quizCollaborator.count as jest.Mock).mockResolvedValue(10);
      await expectCode(
        h.service.addCollaborator('author', 'q1', { userId: 'c2' }),
        BadRequestException,
        'COLLABORATOR_LIMIT',
      );
      (h.prisma.quizCollaborator.count as jest.Mock).mockResolvedValue(1);
      await h.service.addCollaborator('author', 'q1', { userId: 'c2' });
      expect(h.prisma.quizCollaborator.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: { quizId: 'q1', userId: 'c2', role: 'CO_AUTHOR' },
        }),
      );
    });

    it('a collaborator may remove only themselves', async () => {
      const h = harness({
        quiz: { collaborators: [{ userId: 'c1' }, { userId: 'c2' }] },
      });
      await expectCode(
        h.service.removeCollaborator('c1', 'q1', 'c2'),
        ForbiddenException,
        'NOT_QUIZ_AUTHOR',
      );
      await expect(
        h.service.removeCollaborator('c1', 'q1', 'c1'),
      ).resolves.toEqual({ removed: true });
    });

    it('versions flag the draft and the live one; a missing version is 404', async () => {
      const h = harness();
      h.prisma.quizVersion.findMany = jest.fn().mockResolvedValue([
        { version: 2, itemCount: 6 },
        { version: 1, itemCount: 6 },
      ]);
      await expect(h.service.versions('author', 'q1')).resolves.toEqual([
        { version: 2, itemCount: 6, isDraft: true, isLive: false },
        { version: 1, itemCount: 6, isDraft: false, isLive: true },
      ]);
      (h.prisma.quizVersion.findUnique as jest.Mock).mockResolvedValue(null);
      await expectCode(
        h.service.version('author', 'q1', 9),
        NotFoundException,
        'QUIZ_VERSION_NOT_FOUND',
      );
      await expectCode(
        h.service.restoreVersion('author', 'q1', 9),
        NotFoundException,
        'QUIZ_VERSION_NOT_FOUND',
      );
    });

    it('restore copies the older document into the draft with a changelog', async () => {
      const h = harness();
      await h.service.restoreVersion('author', 'q1', 1);
      const call = (h.prisma.quizVersion.upsert as jest.Mock).mock.calls[0][0];
      expect(call.where.quizId_version.version).toBe(2);
      expect(call.update.changelog).toBe('Restored from v1');
    });
  });

  describe('personal lists', () => {
    it('myPlays pages newest first and filters by quiz title with q', async () => {
      const h = harness();
      h.prisma.quizPlay.findMany.mockResolvedValue([
        { id: 'p1' },
        { id: 'p2' },
      ]);
      const page = await h.service.myPlays('u1', undefined, 1);
      expect(h.prisma.quizPlay.findMany.mock.calls[0][0].where).toEqual({
        userId: 'u1',
      });
      expect(page).toEqual({ items: [{ id: 'p1' }], nextCursor: 'p1' });
      await h.service.myPlays('u1', 'p1', 20, '  Capitals ');
      const args = h.prisma.quizPlay.findMany.mock.calls[1][0];
      expect(args.where).toEqual({
        userId: 'u1',
        quiz: { title: { contains: 'Capitals', mode: 'insensitive' } },
      });
      expect(args.cursor).toEqual({ id: 'p1' });
      expect(args.skip).toBe(1);
    });

    it('mine filters by title with q and ignores a blank q', async () => {
      const h = harness();
      h.prisma.quiz.findMany.mockResolvedValue([]);
      await h.service.mine('u1', '   ');
      expect(h.prisma.quiz.findMany.mock.calls[0][0].where).toEqual({
        OR: [{ authorId: 'u1' }, { collaborators: { some: { userId: 'u1' } } }],
        status: { not: 'REMOVED' },
      });
      await h.service.mine('u1', 'عواصم');
      expect(h.prisma.quiz.findMany.mock.calls[1][0].where).toMatchObject({
        title: { contains: 'عواصم', mode: 'insensitive' },
      });
    });
  });

  describe('submitPlay', () => {
    it('hands each item its explanation and picture with the reveal', async () => {
      const doc = fixture('picturebox-1');
      doc.items[0].explanation = 'why';
      const h = harness({ doc });
      const res = await h.service.submitPlay('player', 'q1', {
        version: 1,
        modeId: 'classic',
        answers: allCorrect(doc),
        durationMs: 30_000,
      });
      const first = res.perItem.find((p: any) => p.itemId === doc.items[0].id);
      expect(first).toMatchObject({
        explanation: 'why',
        reveal: {
          text: doc.items[0].answer!.canonical,
          mediaId: doc.items[0].mediaId,
        },
      });
      const second = res.perItem.find((p: any) => p.itemId === doc.items[1].id);
      expect(second.explanation).toBeNull();
      expect(second.reveal.mediaId).toBe(doc.items[1].mediaId);
    });

    it('scores an all-correct play, pays XP and records the leaderboard', async () => {
      const h = harness();
      const res = await h.service.submitPlay('player', 'q1', {
        version: 1,
        modeId: 'classic',
        answers: allCorrect(h.doc),
        durationMs: 30_000,
      });
      expect(res.correct).toBe(h.doc.items.length);
      expect(res.total).toBe(h.doc.items.length);
      expect(res.perItem.every((p: any) => p.isCorrect)).toBe(true);
      expect(res.xpAwarded).toBe(Math.min(200, Math.round(res.score / 50)));
      expect(res.rank).toBe(1);
      expect(res.bingo).toBeNull();
      expect(h.prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'player' },
        data: { xp: { increment: res.xpAwarded } },
      });
      expect(h.prisma.leaderboardEntry.upsert).toHaveBeenCalled();
      expect(h.gamification.onPlay).toHaveBeenCalledWith(
        'player',
        false,
        expect.objectContaining({ quizId: 'q1', context: 'SOLO' }),
      );
    });

    it('keeps the Daily Dose to one play a day, whatever language it came in', async () => {
      const h = harness();
      const daily = () =>
        h.service.submitPlay('player', 'q1', {
          version: 1,
          modeId: 'classic',
          answers: allCorrect(h.doc),
          durationMs: 30_000,
          context: 'DAILY',
        });
      await daily();
      (h.prisma.quizPlay.findFirst as jest.Mock).mockResolvedValue({
        id: 'earlier',
      });
      await daily();
      expect(h.prisma.quizPlay.findFirst).toHaveBeenCalledWith({
        where: {
          userId: 'player',
          context: 'DAILY',
          createdAt: { gte: expect.any(Date) },
        },
        select: { id: true },
      });
      const contexts = h.gamification.onPlay.mock.calls.map(
        (c) => c[2].context,
      );
      expect(contexts).toEqual(['DAILY', 'SOLO']);
    });

    it('rejects duplicate and unknown items', async () => {
      const h = harness();
      const a = allCorrect(h.doc);
      await expectCode(
        h.service.submitPlay('p', 'q1', {
          version: 1,
          modeId: 'classic',
          answers: [a[0], a[0]],
          durationMs: 5000,
        }),
        BadRequestException,
        'DUPLICATE_ANSWER',
      );
      await expectCode(
        h.service.submitPlay('p', 'q1', {
          version: 1,
          modeId: 'classic',
          answers: [{ ...a[0], itemId: 'zz' }],
          durationMs: 5000,
        }),
        BadRequestException,
        'UNKNOWN_ITEM',
      );
    });

    it('rejects a mode that does not apply to the format', async () => {
      const h = harness();
      await expectCode(
        h.service.submitPlay('p', 'q1', {
          version: 1,
          modeId: 'live-5',
          answers: [],
          durationMs: 0,
        }),
        BadRequestException,
        'MODE_NOT_APPLICABLE',
      );
    });

    it('refuses a party mode: it is played live only', async () => {
      const h = harness();
      await expectCode(
        h.service.submitPlay('p', 'q1', {
          version: 1,
          modeId: 'party',
          answers: [],
          durationMs: 0,
        }),
        BadRequestException,
        'MODE_LIVE_ONLY',
      );
    });

    it('refuses a mode two teams answer together: it is played live only', async () => {
      const h = harness();
      await expectCode(
        h.service.submitPlay('p', 'q1', {
          version: 1,
          modeId: 'teams',
          answers: [],
          durationMs: 0,
        }),
        BadRequestException,
        'MODE_LIVE_ONLY',
      );
    });

    it('an unpublished version is the author’s only, and never ranks', async () => {
      const h = harness({ published: false });
      await expectCode(
        h.service.submitPlay('p', 'q1', {
          version: 2,
          modeId: 'classic',
          answers: [],
          durationMs: 0,
        }),
        NotFoundException,
        'QUIZ_VERSION_NOT_FOUND',
      );
      const own = await h.service.submitPlay('author', 'q1', {
        version: 2,
        modeId: 'classic',
        answers: allCorrect(h.doc),
        durationMs: 9000,
      });
      expect(own.rank).toBeNull();
      expect(h.prisma.leaderboardEntry.upsert).not.toHaveBeenCalled();
    });

    it('an UNLISTED quiz is playable by the author or through a pack grant', async () => {
      const denied = harness({ quiz: { status: 'UNLISTED' } });
      await expectCode(
        denied.service.submitPlay('p', 'q1', {
          version: 1,
          modeId: 'classic',
          answers: [],
          durationMs: 0,
        }),
        NotFoundException,
        'QUIZ_NOT_FOUND',
      );
      const granted = harness({
        quiz: { status: 'UNLISTED' },
        packGrant: true,
      });
      await expect(
        granted.service.submitPlay('p', 'q1', {
          version: 1,
          modeId: 'classic',
          answers: [],
          durationMs: 0,
          packId: '00000000-0000-4000-8000-000000000001',
          context: 'PACK',
        }),
      ).resolves.toMatchObject({ correct: 0 });
      expect(granted.prisma.aiPackItem.updateMany).toHaveBeenCalled();
    });

    it('unanswered items count toward the total; extra items do not', async () => {
      const doc = fixture('classic-2');
      const h = harness({ doc });
      const regular = doc.items.filter((i) => !i.extra);
      const res = await h.service.submitPlay('p', 'q1', {
        version: 1,
        modeId: 'classic',
        answers: allCorrect(doc).slice(0, 1),
        durationMs: 3000,
      });
      expect(res.total).toBe(regular.length);
      expect(res.correct).toBe(1);
    });

    it('minefield and sudden death stop at the first wrong answer', async () => {
      for (const slug of ['minefield', 'sudden-death']) {
        const h = harness();
        const answers = allCorrect(h.doc);
        answers[1] = { ...answers[1], payload: { text: 'wrong' } };
        const res = await h.service.submitPlay('p', 'q1', {
          version: 1,
          modeId: slug,
          answers,
          durationMs: 10_000,
        });
        expect(res.correct).toBe(1);
        const play = (h.prisma.quizPlay.create as jest.Mock).mock.calls[0][0]
          .data;
        expect(play.answers).toHaveLength(2);
      }
    });

    it('scores at the chosen level with the effective rules and stores it', async () => {
      const medium = harness();
      const base = await medium.service.submitPlay('p', 'q1', {
        version: 1,
        modeId: 'classic',
        answers: allCorrect(medium.doc),
        durationMs: 30_000,
      });
      expect(
        (medium.prisma.quizPlay.create as jest.Mock).mock.calls[0][0].data
          .difficulty,
      ).toBe('MEDIUM');

      const hard = harness();
      const res = await hard.service.submitPlay('p', 'q1', {
        version: 1,
        modeId: 'classic',
        answers: allCorrect(hard.doc),
        durationMs: 30_000,
        difficulty: 'HARD',
      });
      const expected = scorePlay(
        hard.doc.items.map((i): PlayScoreItem => ({
          itemId: i.id,
          isCorrect: true,
          latencyMs: 1000,
          difficulty: i.difficulty ?? 'MEDIUM',
          extra: i.extra,
        })),
        applyDifficulty(mergeRules({}), 'HARD'),
      );
      expect(res.score).toBe(expected.score);
      expect(res.maxScore).toBe(expected.maxScore);
      expect(res.score).toBeGreaterThan(base.score);
      expect(
        (hard.prisma.quizPlay.create as jest.Mock).mock.calls[0][0].data
          .difficulty,
      ).toBe('HARD');
    });

    it('EASY minefield keeps three lives; HARD charges wrong answers but never below zero', async () => {
      const easy = harness();
      const answers = allCorrect(easy.doc);
      answers[0] = { ...answers[0], payload: { text: 'wrong' } };
      answers[1] = { ...answers[1], payload: { text: 'wrong' } };
      const res = await easy.service.submitPlay('p', 'q1', {
        version: 1,
        modeId: 'minefield',
        answers,
        durationMs: 10_000,
        difficulty: 'EASY',
      });
      expect(res.correct).toBe(
        easy.doc.items.filter((i) => !i.extra).length - 2,
      );
      const hard = harness();
      const stopped = await hard.service.submitPlay('p', 'q1', {
        version: 1,
        modeId: 'minefield',
        answers,
        durationMs: 10_000,
        difficulty: 'HARD',
      });
      expect(stopped.correct).toBe(0);
      expect(stopped.score).toBe(0);
      const wrongs = harness();
      const allWrong = await wrongs.service.submitPlay('p', 'q1', {
        version: 1,
        modeId: 'classic',
        answers: allCorrect(wrongs.doc).map((a) => ({
          ...a,
          payload: { text: 'wrong' },
        })),
        durationMs: 10_000,
        difficulty: 'HARD',
      });
      expect(allWrong.score).toBe(0);
      expect(allWrong.maxScore).toBeGreaterThan(0);
    });

    it('guests, gave-up and unfinished plays never reach the leaderboard', async () => {
      const cases: Array<[Record<string, unknown>, Record<string, unknown>]> = [
        [{ isGuest: true, country: null }, {}],
        [{ isGuest: false, country: 'EG' }, { gaveUp: true }],
        [{ isGuest: false, country: 'EG' }, { finished: false }],
      ];
      for (const [user, extra] of cases) {
        const h = harness({ user });
        const res = await h.service.submitPlay('p', 'q1', {
          version: 1,
          modeId: 'classic',
          answers: allCorrect(h.doc),
          durationMs: 9000,
          ...extra,
        });
        expect(res.rank).toBeNull();
        expect(h.prisma.leaderboardEntry.upsert).not.toHaveBeenCalled();
      }
    });

    it('a play the app was left during is saved and pays XP, but one clock for the quiz keeps it off the leaderboard', async () => {
      const h = harness();
      const res = await h.service.submitPlay('p', 'q1', {
        version: 1,
        modeId: 'classic',
        answers: allCorrect(h.doc),
        durationMs: 9000,
        leftApp: true,
      });
      expect(res.rank).toBeNull();
      expect(res.xpAwarded).toBeGreaterThan(0);
      expect(h.prisma.leaderboardEntry.upsert).not.toHaveBeenCalled();
      expect(h.prisma.quizPlay.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ leftApp: true, finished: true }),
        }),
      );
    });

    it('under a per-item timer the app has already taken the question, so the play still ranks', async () => {
      const h = harness();
      await h.service.submitPlay('p', 'q1', {
        version: 1,
        modeId: 'sudden-death',
        answers: allCorrect(h.doc),
        durationMs: 9000,
        leftApp: true,
      });
      expect(h.prisma.leaderboardEntry.upsert).toHaveBeenCalled();
      expect(h.prisma.quizPlay.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ leftApp: true }),
        }),
      );
    });

    it('a play that stayed in the app is recorded as such', async () => {
      const h = harness();
      await h.service.submitPlay('p', 'q1', {
        version: 1,
        modeId: 'classic',
        answers: allCorrect(h.doc),
        durationMs: 9000,
      });
      expect(h.prisma.leaderboardEntry.upsert).toHaveBeenCalled();
      expect(h.prisma.quizPlay.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ leftApp: false }),
        }),
      );
    });

    it('a leaderboard entry only improves on a higher score or the same score faster', async () => {
      const h = harness();
      const first = await h.service.submitPlay('p', 'q1', {
        version: 1,
        modeId: 'classic',
        answers: allCorrect(h.doc),
        durationMs: 20_000,
      });
      const same = harness({
        leaderboard: { bestScore: first.score, bestTimeMs: 10_000 },
      });
      await same.service.submitPlay('p', 'q1', {
        version: 1,
        modeId: 'classic',
        answers: allCorrect(h.doc),
        durationMs: 20_000,
      });
      expect(same.prisma.leaderboardEntry.upsert).not.toHaveBeenCalled();
      const faster = harness({
        leaderboard: { bestScore: first.score, bestTimeMs: 30_000 },
      });
      await faster.service.submitPlay('p', 'q1', {
        version: 1,
        modeId: 'classic',
        answers: allCorrect(h.doc),
        durationMs: 20_000,
      });
      expect(faster.prisma.leaderboardEntry.upsert).toHaveBeenCalled();
    });

    it('a bingo mode needs a dealt card seed', async () => {
      const h = harness({ doc: fixture('clickable-5') });
      await expectCode(
        h.service.submitPlay('p', 'q1', {
          version: 1,
          modeId: 'trivia-bingo',
          answers: [],
          durationMs: 0,
        }),
        BadRequestException,
        'BINGO_CARD_REQUIRED',
      );
      const tiny = fixture('clickable-4');
      tiny.pool = tiny.pool!.slice(0, 3);
      const small = harness({ doc: tiny });
      await expectCode(
        small.service.submitPlay('p', 'q1', {
          version: 1,
          modeId: 'trivia-bingo',
          answers: [],
          durationMs: 0,
          cardSeed: 'abcdefgh',
        }),
        BadRequestException,
        'BINGO_POOL_TOO_SMALL',
      );
    });

    describe('client timing is not trusted', () => {
      const perItem = mergeRules(modeBySlug('sudden-death').rules);
      const localScore = (doc: QuizDocument, latencyMs: number) =>
        scorePlay(
          doc.items.map((i): PlayScoreItem => ({
            itemId: i.id,
            isCorrect: true,
            latencyMs,
            difficulty: i.difficulty ?? 'MEDIUM',
          })),
          perItem,
          perItem.timer.seconds * 1000,
        ).score;

      it('a claimed zero latency scores as the fastest plausible answer, not instant', async () => {
        const h = harness();
        const res = await h.service.submitPlay('p', 'q1', {
          version: 1,
          modeId: 'sudden-death',
          answers: allCorrect(h.doc, 0),
          durationMs: 10_000,
        });
        expect(res.score).toBeLessThan(localScore(h.doc, 0));
        expect(res.score).toBe(localScore(h.doc, 250));
      });

      it('an honest latency is scored as sent', async () => {
        const h = harness();
        const res = await h.service.submitPlay('p', 'q1', {
          version: 1,
          modeId: 'sudden-death',
          answers: allCorrect(h.doc, 1800),
          durationMs: 60_000,
        });
        expect(res.score).toBe(localScore(h.doc, 1800));
      });

      it('the stored duration is at least the time the answers took', async () => {
        const h = harness();
        await h.service.submitPlay('p', 'q1', {
          version: 1,
          modeId: 'classic',
          answers: allCorrect(h.doc, 2000),
          durationMs: 0,
        });
        const play = (h.prisma.quizPlay.create as jest.Mock).mock.calls[0][0]
          .data;
        expect(play.durationMs).toBe(h.doc.items.length * 2000);
        const lb = (h.prisma.leaderboardEntry.upsert as jest.Mock).mock
          .calls[0][0];
        expect(lb.create.bestTimeMs).toBe(h.doc.items.length * 2000);
      });

      it('zero latencies and zero duration still cost the per-answer floor', async () => {
        const h = harness();
        await h.service.submitPlay('p', 'q1', {
          version: 1,
          modeId: 'classic',
          answers: allCorrect(h.doc, 0),
          durationMs: 0,
        });
        const play = (h.prisma.quizPlay.create as jest.Mock).mock.calls[0][0]
          .data;
        expect(play.durationMs).toBe(h.doc.items.length * 250);
      });

      it('under a per-item timer the duration cannot exceed every item timing out', async () => {
        const h = harness();
        await h.service.submitPlay('p', 'q1', {
          version: 1,
          modeId: 'sudden-death',
          answers: allCorrect(h.doc, 60_000),
          durationMs: 7_000_000,
        });
        const play = (h.prisma.quizPlay.create as jest.Mock).mock.calls[0][0]
          .data;
        expect(play.durationMs).toBe(h.doc.items.length * 10_000);
      });
    });
  });

  describe('question banks', () => {
    const bankDoc = (n = 60): QuizDocument =>
      ({
        version: 1,
        format: 'MULTIPLE_CHOICE',
        settings: {
          defaultInput: 'mcq',
          allowedInputs: ['mcq'],
          shuffleOptions: true,
        },
        items: Array.from({ length: n }, (_, i) => ({
          id: `q${i}`,
          prompt: { kind: 'text', text: `Question ${i}?` },
          input: {
            kind: 'mcq',
            options: ['a', 'b', 'c', 'd'].map((o) => ({
              id: `q${i}${o}`,
              text: `Option ${o}`,
            })),
            correctOptionId: `q${i}a`,
          },
          explanation: `Because ${i}`,
          difficulty: i % 5 < 2 ? 'EASY' : i % 5 < 4 ? 'MEDIUM' : 'HARD',
        })),
      }) as unknown as QuizDocument;

    const bankHarness = (
      opts: Parameters<typeof harness>[0] = {},
      doc = bankDoc(),
    ) =>
      harness({
        doc,
        answerKeys: computeAnswerKeys(doc, 'salt'),
        ...opts,
        quiz: { drawCount: 10, ...opts.quiz },
      });

    const answersFor = (doc: QuizDocument, ids: string[], right = true) =>
      ids.map((id) => ({
        itemId: id,
        payload: { optionId: right ? `${id}a` : `${id}b` },
        latencyMs: 1500,
      }));

    describe('getPublic', () => {
      it('deals one round with its keys only, and the same round until it is played', async () => {
        const h = bankHarness();
        const out = await h.service.getPublic('q1', 'player');
        expect(out.doc!.items).toHaveLength(10);
        const ids = out.doc!.items.map((i) => i.id);
        expect(Object.keys((out.answerKeys as any).items).sort()).toEqual(
          [...ids].sort(),
        );
        expect((out.answerKeys as any).salt).toBe('salt');
        for (const item of out.doc!.items)
          expect(item.input.correctOptionId).toBeUndefined();
        expect(out.bank).toEqual({
          drawId: expect.any(String),
          drawCount: 10,
          total: 60,
          seen: 0,
          roundsLeft: 18,
          finished: false,
        });
        // Easy questions open the round and hard ones close it.
        const levels = out.doc!.items.map((i) => i.difficulty);
        expect(levels.slice(0, 4)).toEqual(['EASY', 'EASY', 'EASY', 'EASY']);
        expect(levels.slice(8)).toEqual(['HARD', 'HARD']);

        const again = await h.service.getPublic('q1', 'player');
        expect(again.doc!.items.map((i) => i.id)).toEqual(ids);
        expect(again.bank).toEqual(out.bank);
      });

      it('deals a reader without an account a round it does not keep', async () => {
        const h = bankHarness();
        const out = await h.service.getPublic('q1');
        expect(out.doc!.items).toHaveLength(10);
        expect(out.bank).toMatchObject({ drawId: null, total: 60 });
        expect(h.bankRow.row()).toBeNull();
      });

      it('asks a player whose token expired to refresh, on a bank only', async () => {
        const h = bankHarness();
        await expectCode(
          h.service.getPublic('q1', undefined, { tokenExpired: true }),
          UnauthorizedException,
          'UNAUTHORIZED',
        );
        const plain = harness();
        const out = await plain.service.getPublic('q1', undefined, {
          tokenExpired: true,
        });
        expect(out.doc!.items).toHaveLength(plain.doc.items.length);
        expect(out.bank).toBeNull();
      });

      it('answers a finished bank with its card and no document', async () => {
        const doc = bankDoc(40);
        const seen = Object.fromEntries(
          doc.items.map((i) => [i.id, BANK_MAX_VIEWS]),
        );
        const h = bankHarness({ bankRow: { seen } }, doc);
        const out = await h.service.getPublic('q1', 'player');
        expect(out).toMatchObject({
          id: 'q1',
          doc: null,
          answerKeys: null,
          preload: [],
          bank: {
            drawId: null,
            drawCount: 10,
            total: 40,
            seen: 40,
            roundsLeft: 0,
            finished: true,
          },
        });
        expect(h.media.manifestFor).not.toHaveBeenCalled();
      });
    });

    describe('submitPlay', () => {
      it('scores the round, counts it as seen, ranks it and deals other questions next', async () => {
        const h = bankHarness();
        const first = await h.service.getPublic('q1', 'player');
        const ids = first.doc!.items.map((i) => i.id);
        const res = await h.service.submitPlay('player', 'q1', {
          version: 1,
          modeId: 'classic',
          answers: answersFor(h.doc, ids),
          durationMs: 40_000,
        });
        expect(res).toMatchObject({ correct: 10, total: 10, rank: 1 });
        expect(res.perItem.map((p: any) => p.itemId).sort()).toEqual(
          [...ids].sort(),
        );
        expect(res.perItem[0].explanation).toMatch(/^Because /);
        expect(res.bank).toEqual({
          drawCount: 10,
          total: 60,
          seen: 10,
          roundsLeft: 17,
          finished: false,
        });
        expect(h.bankRow.row()).toMatchObject({
          rounds: 1,
          drawId: null,
          prevItemIds: ids,
        });
        expect(h.prisma.leaderboardEntry.upsert).toHaveBeenCalledTimes(1);

        const next = await h.service.getPublic('q1', 'player');
        const nextIds = next.doc!.items.map((i) => i.id);
        expect(nextIds).toHaveLength(10);
        expect(nextIds.filter((id) => ids.includes(id))).toEqual([]);
        expect(next.bank).toMatchObject({ seen: 10, roundsLeft: 17 });
      });

      it('counts the unanswered questions of the round as wrong, not the pool', async () => {
        const h = bankHarness();
        const first = await h.service.getPublic('q1', 'player');
        const ids = first.doc!.items.map((i) => i.id);
        const res = await h.service.submitPlay('player', 'q1', {
          version: 1,
          modeId: 'classic',
          answers: answersFor(h.doc, ids.slice(0, 3)),
          durationMs: 20_000,
          finished: false,
          gaveUp: true,
        });
        expect(res).toMatchObject({ correct: 3, total: 10, rank: null });
        expect(res.perItem).toHaveLength(10);
        // A round given up on still uses its questions.
        expect(res.bank).toMatchObject({ seen: 10 });
        expect(h.prisma.quizPlay.create.mock.calls[0][0].data).toMatchObject({
          total: 10,
          correct: 3,
        });
      });

      it('scores a play sent twice against its round again, without ranking or counting it', async () => {
        const h = bankHarness();
        const first = await h.service.getPublic('q1', 'player');
        const ids = first.doc!.items.map((i) => i.id);
        const play = {
          version: 1,
          modeId: 'classic',
          answers: answersFor(h.doc, ids),
          durationMs: 40_000,
        };
        await h.service.submitPlay('player', 'q1', play);
        const seenOnce = { ...h.bankRow.row()!.seen };
        const again = await h.service.submitPlay('player', 'q1', play);
        expect(again).toMatchObject({ correct: 10, total: 10, rank: null });
        expect(again.bank).toMatchObject({ seen: 10, roundsLeft: 17 });
        expect(h.bankRow.row()).toMatchObject({ rounds: 1, seen: seenOnce });
        expect(h.prisma.leaderboardEntry.upsert).toHaveBeenCalledTimes(1);
      });

      it('takes a round it never dealt as a whole round, unranked', async () => {
        const h = bankHarness();
        const res = await h.service.submitPlay('player', 'q1', {
          version: 1,
          modeId: 'classic',
          answers: answersFor(h.doc, ['q1', 'q2', 'q3']),
          durationMs: 20_000,
        });
        expect(res).toMatchObject({ correct: 3, total: 10, rank: null });
        expect(res.perItem.map((p: any) => p.itemId)).toEqual([
          'q1',
          'q2',
          'q3',
        ]);
        expect(res.bank).toMatchObject({ seen: 3 });
        expect(h.bankRow.row()).toMatchObject({
          seen: { q1: 1, q2: 1, q3: 1 },
          rounds: 1,
        });
        expect(h.prisma.leaderboardEntry.upsert).not.toHaveBeenCalled();
      });

      it('refuses a play that answers more than a round holds', async () => {
        const h = bankHarness();
        const eleven = h.doc.items.slice(0, 11).map((i) => i.id);
        await expectCode(
          h.service.submitPlay('player', 'q1', {
            version: 1,
            modeId: 'classic',
            answers: answersFor(h.doc, eleven),
            durationMs: 20_000,
          }),
          BadRequestException,
          'BANK_ROUND_MISMATCH',
        );
        expect(h.prisma.quizPlay.create).not.toHaveBeenCalled();
      });

      it('caps the time of a round by its own length under a per-question timer', async () => {
        const h = bankHarness();
        const first = await h.service.getPublic('q1', 'player');
        const ids = first.doc!.items.map((i) => i.id);
        const seconds = mergeRules(modeBySlug('sudden-death').rules).timer
          .seconds;
        await h.service.submitPlay('player', 'q1', {
          version: 1,
          modeId: 'sudden-death',
          answers: answersFor(h.doc, ids),
          durationMs: 99_999_999,
        });
        expect(h.prisma.quizPlay.create.mock.calls[0][0].data.durationMs).toBe(
          seconds * 1000 * 10,
        );
      });

      it('leaves an ordinary quiz as it was', async () => {
        const h = harness();
        const res = await h.service.submitPlay('player', 'q1', {
          version: 1,
          modeId: 'classic',
          answers: allCorrect(h.doc),
          durationMs: 30_000,
        });
        expect(res.bank).toBeNull();
        expect(res.total).toBe(h.doc.items.length);
        expect(h.bankRow.row()).toBeNull();
      });
    });
  });

  describe('dispute', () => {
    const typedDoc = () => {
      const doc = fixture('classic-1');
      doc.items[0].answer = { canonical: 'القاهرة', aliases: ['Cairo'] };
      return doc;
    };

    it('is capped per user per day', async () => {
      const h = harness({ doc: typedDoc() });
      const day = new Date().toISOString().slice(0, 10);
      h.redis.store.kv.set(`dispute:p:${day}`, '20');
      await expectCode(
        h.service.dispute('p', 'q1', { itemId: 'i1', typed: 'x' }),
        ForbiddenException,
        'DISPUTE_LIMIT',
      );
    });

    it('needs a published quiz, a known item and a typed input', async () => {
      await expectCode(
        harness({ quiz: { publishedVersion: 0 } }).service.dispute('p', 'q1', {
          itemId: 'i1',
          typed: 'x',
        }),
        NotFoundException,
        'QUIZ_NOT_FOUND',
      );
      await expectCode(
        harness({ published: false }).service.dispute('p', 'q1', {
          itemId: 'i1',
          typed: 'x',
        }),
        NotFoundException,
        'QUIZ_VERSION_NOT_FOUND',
      );
      await expectCode(
        harness().service.dispute('p', 'q1', { itemId: 'zz', typed: 'x' }),
        NotFoundException,
        'ITEM_NOT_FOUND',
      );
      await expectCode(
        harness({ doc: fixture('mcq-2') }).service.dispute('p', 'q1', {
          itemId: 'f1',
          typed: 'x',
        }),
        BadRequestException,
        'NOT_TYPED',
      );
    });

    it('an answer the matcher accepts is reported as a match without a write', async () => {
      const h = harness({ doc: typedDoc() });
      await expect(
        h.service.dispute('p', 'q1', { itemId: 'i1', typed: 'القاهره' }),
      ).resolves.toMatchObject({ accepted: true, source: 'match' });
      expect(h.prisma.$transaction).not.toHaveBeenCalled();
    });

    it('a near miss becomes an alias on the live version with fresh answer keys', async () => {
      const h = harness({ doc: typedDoc() });
      const out = await h.service.dispute('p', 'q1', {
        itemId: 'i1',
        typed: 'Cairoo',
      });
      expect(out).toMatchObject({
        accepted: true,
        source: 'fuzzy',
        alias: 'Cairoo',
      });
      const live = (h.prisma.quizVersion.update as jest.Mock).mock.calls[0][0];
      const item = live.data.doc.items.find((i: Item) => i.id === 'i1');
      expect(item.answer.aliases).toEqual(['Cairo', 'Cairoo']);
      expect(live.data.answerKeys.items.i1).toHaveLength(
        computeAnswerKeys(live.data.doc).items.i1.length,
      );
      expect(live.data.answerKeys.items.i1.length).toBeGreaterThan(
        computeAnswerKeys(typedDoc()).items.i1.length,
      );
      expect(h.audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'quiz.alias_added' }),
      );
    });

    it('without the AI a different answer is rejected by the rules', async () => {
      const h = harness({ doc: typedDoc() });
      await expect(
        h.service.dispute('p', 'q1', { itemId: 'i1', typed: 'Paris' }),
      ).resolves.toMatchObject({ accepted: false, source: 'rules' });
      expect(h.audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'quiz.dispute_rejected' }),
      );
    });

    it('the AI referee can accept, and a failing AI falls back to the rules verdict', async () => {
      const h = harness({ doc: typedDoc(), aiAvailable: true });
      h.ai.generateJson.mockResolvedValueOnce({
        data: { accepted: true, reason: 'same city', alias: ' Al Qahira ' },
      });
      await expect(
        h.service.dispute('p', 'q1', { itemId: 'i1', typed: 'al qahira' }),
      ).resolves.toEqual({
        accepted: true,
        source: 'ai',
        alias: 'Al Qahira',
        reason: 'same city',
      });
      h.ai.generateJson.mockRejectedValueOnce(new Error('down'));
      await expect(
        h.service.dispute('p', 'q1', { itemId: 'i1', typed: 'Paris' }),
      ).resolves.toMatchObject({ accepted: false, source: 'rules' });
    });
  });

  describe('analytics', () => {
    it('locks per-item detail behind creatorAnalytics when subscriptions are on', async () => {
      const h = harness({ flags: { subscription: true } });
      h.prisma.quizPlay.aggregate = jest.fn().mockResolvedValue({
        _count: { _all: 0 },
        _avg: { durationMs: null, score: null },
      });
      h.prisma.quizPlay.groupBy = jest.fn().mockResolvedValue([]);
      h.prisma.match.count = jest.fn().mockResolvedValue(0);
      const out = await h.service.analytics('author', 'q1', {});
      expect(out).toMatchObject({
        items: null,
        locked: 'creatorAnalytics',
        days: 30,
      });
    });

    it('keeps the detail for an author whose plan grants it, and for everyone while nothing is sold', async () => {
      const stub = (h: ReturnType<typeof harness>) => {
        h.prisma.quizPlay.aggregate = jest.fn().mockResolvedValue({
          _count: { _all: 0 },
          _avg: { durationMs: null, score: null },
        });
        h.prisma.quizPlay.groupBy = jest.fn().mockResolvedValue([]);
        h.prisma.match.count = jest.fn().mockResolvedValue(0);
        h.prisma.quizPlay.findMany = jest.fn().mockResolvedValue([]);
      };
      const granted = harness({ flags: { subscription: true } });
      stub(granted);
      granted.entitlements.has.mockResolvedValue(true);
      expect(
        (await granted.service.analytics('author', 'q1', {})).locked,
      ).toBeNull();
      expect(granted.entitlements.has).toHaveBeenCalledWith(
        'author',
        'creatorAnalytics',
      );

      // No flag row at all is "nothing is sold", never a lock.
      const unsold = harness();
      stub(unsold);
      unsold.entitlements.has.mockResolvedValue(false);
      expect(
        (await unsold.service.analytics('author', 'q1', {})).locked,
      ).toBeNull();
    });
  });
});
