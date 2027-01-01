import { randomBytes } from 'crypto';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  Difficulty,
  LeaderboardEntry,
  Prisma,
  QuizFormat,
  QuizStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { AuditService } from '../audit/audit.service';
import { EntitlementService } from '../subscription/entitlement.service';
import {
  DEFAULT_MATCH,
  matchTyped,
  normalize,
} from '../answer-match/normalize';
import { DareStore } from '../dares/dare.store';
import { roundOfPlay } from '../dares/dares';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import { searchTerm } from '../common/utils/search-term';
import { JsonSchemaService } from '../common/schema/json-schema.service';
import { ModeService } from '../mode/mode.service';
import { MediaService } from '../media/media.service';
import { AiService } from '../ai/ai.service';
import { HOUSE_USERNAMES, LAMMA_AI_USERNAME } from '../pack/pack.constants';
import { QueueService } from '../queue/queue.service';
import { QUEUES } from '../queue/queue.constants';
import { GamificationService } from '../gamification/gamification.service';
import { scorePlay, PlayScoreItem } from '../scoring/scoring';
import { isTeamPlay, type ModeRules } from '../mode/mode-rules';
import {
  applyDifficulty,
  contentDifficultiesFor,
  type DifficultyLevel,
} from '../mode/difficulty';
import {
  bingoSize,
  buildCard,
  countLines,
  lineBonus,
  type BingoCard,
} from '../mode/bingo';
import {
  FORMAT_INPUTS,
  QuizDocument,
  type Item,
  checkAnswer,
  computeAnswerKeys,
  itemDifficulty,
  revealFor,
  sanitizeDocument,
  validateDocumentSemantics,
  AnswerPayload,
  matchOptionsOf,
  TEXT_INPUTS,
} from './quiz-document';
import { CATEGORY_REF_SELECT } from './quiz-card';
import { estimateSeconds } from './estimate';
import { QuizBankService, type BankQuiz } from './quiz-bank.service';
import { type GameDef, gameOf, playsGame } from '../games/games';
import { OccasionStore } from '../occasion/occasion.store';
import {
  TOPIC_TAG,
  roundDocument,
  roundKeys,
  type RoundMatch,
} from './bank-draw';
import {
  CheckItemDto,
  CreateQuizDto,
  LeaderboardQuery,
  ListQuizzesQuery,
  SubmitPlayDto,
  UpdateDraftDto,
  BingoCardQuery,
  AddCollaboratorDto,
  DisputeDto,
  AnalyticsQuery,
  type QuizVisibility,
} from './dto/quiz.dto';
import { coded, DEFAULT_LOCALE, Locale, localeLabel, t } from '../i18n';
import {
  CONTENT_RULES_PROMPT,
  checkContent,
  isQuranicCategory,
} from '../content-policy/content-policy';
import {
  type PolicyReport,
  policyFlags,
  policyNotes,
  policyReport,
  refusedViolations,
} from '../content-policy/policy-report';
import type { QuizMeta } from '../content-policy/policy-text';
import { quranIndex } from '../content-policy/quran-corpus';
import { recordServerEvent } from '../analytics/server-events';

const DISPUTES_PER_DAY = 20;

/**
 * Solo plays report their own timing, so a latency below a human reaction
 * time is raised to this floor before it earns a speed bonus.
 */
export const MIN_ANSWER_MS = 250;

/** Score desc, then time asc, then whoever set it first; the id keeps equal rows stable. */
const LEADERBOARD_ORDER: Prisma.LeaderboardEntryOrderByWithRelationInput[] = [
  { bestScore: 'desc' },
  { bestTimeMs: 'asc' },
  { updatedAt: 'asc' },
  { id: 'asc' },
];

const REFEREE_SYSTEM = `You are the referee of a trivia game. A player typed an answer that the matcher did not accept. Decide whether it should count as correct for the canonical answer. Accept: transliterations between Arabic and Latin script, alternative official or widely used names and nicknames, dialect spellings, unambiguous misspellings, a missing or extra article or title. Reject: a different entity, an answer that is only partly right, an answer that could mean several things, or a guess that merely shares letters. The input gives quizLang (the language of the quiz) and replyLang (the language of the player). Reply with JSON only: {"accepted":true|false,"reason":"short reason written in replyLang","alias":"the typed answer cleaned up, when accepted"}.

${CONTENT_RULES_PROMPT}
They bind what you write: an answer that breaks them is rejected, and no alias or reason you return does.`;

/** What the content rules read of a quiz besides its document. */
const POLICY_META_SELECT = {
  title: true,
  description: true,
  tags: true,
  category: { select: { slug: true } },
  subcategory: { select: { slug: true } },
} satisfies Prisma.QuizSelect;

type PolicyMeta = Prisma.QuizGetPayload<{ select: typeof POLICY_META_SELECT }>;

export const PUBLIC_STATUSES: QuizStatus[] = [
  'LAB',
  'CURATOR_PICK',
  'EDITOR_PICK',
  'FEATURED',
];

/** How many private packs one player may keep. */
export const PRIVATE_QUIZ_CAP = 50;

/** First publishes per calendar month by creator trust level. */
const MONTHLY_PUBLISH_LIMIT: Record<number, number> = {
  0: 5,
  1: 11,
  2: 25,
  3: Number.POSITIVE_INFINITY,
};

const QUIZ_CARD_SELECT = {
  id: true,
  title: true,
  description: true,
  lang: true,
  format: true,
  categoryId: true,
  subcategoryId: true,
  tags: true,
  difficulty: true,
  status: true,
  defaultModeId: true,
  publishedVersion: true,
  itemCount: true,
  drawCount: true,
  estimatedSeconds: true,
  coverMediaId: true,
  isAiGenerated: true,
  isPremium: true,
  plays: true,
  finishes: true,
  avgScorePct: true,
  ratingSum: true,
  ratingCount: true,
  favoritesCount: true,
  commentsCount: true,
  publishedAt: true,
  featuredAt: true,
  createdAt: true,
  updatedAt: true,
  author: { select: { id: true, name: true, username: true, avatarUrl: true } },
  category: { select: CATEGORY_REF_SELECT },
  subcategory: { select: { id: true, slug: true, nameAr: true, nameEn: true } },
} satisfies Prisma.QuizSelect;

export function emptyDocument(format: QuizFormat): QuizDocument {
  const inputs = FORMAT_INPUTS[format];
  return {
    version: 1,
    format,
    settings: { defaultInput: inputs[0], allowedInputs: [inputs[0]] },
    items: [],
  };
}

export { estimateSeconds };

/** Stands in for a question of a round the server cannot name; never sent to the app. */
const UNPLACED_ITEM = 'unplaced:';

@Injectable()
export class QuizService {
  private readonly logger = new Logger(QuizService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly flags: FeatureFlagService,
    private readonly schema: JsonSchemaService,
    private readonly modes: ModeService,
    private readonly media: MediaService,
    private readonly ai: AiService,
    private readonly queues: QueueService,
    private readonly gamification: GamificationService,
    private readonly redis: RedisService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementService,
    private readonly bank: QuizBankService,
    private readonly dares: DareStore,
    private readonly occasions: OccasionStore,
  ) {}

  /** JSON Schema check only (used by the AI drafter before semantic validation). */
  validateDocumentSchemaOnly(doc: unknown, format: QuizFormat): string[] {
    const errors = this.schema.validate('quiz-document', doc);
    if ((doc as { format?: string })?.format !== format)
      errors.push('format mismatch');
    return errors;
  }

  // ─── Validation ───────────────────────────────────────────────────

  /** Schema + semantic validation. Throws 400 with the list of problems. */
  validateDocument(doc: unknown, format: QuizFormat): QuizDocument {
    const schemaErrors = this.schema.validate('quiz-document', doc);
    if (schemaErrors.length) {
      throw new BadRequestException(
        coded('INVALID_DOCUMENT', undefined, { errors: schemaErrors }),
      );
    }
    const typed = doc as QuizDocument;
    if (typed.format !== format) {
      throw new BadRequestException(
        coded('INVALID_DOCUMENT', undefined, {
          details: ['Document format does not match the quiz'],
        }),
      );
    }
    const semantic = validateDocumentSemantics(typed);
    if (semantic.length) {
      throw new BadRequestException(
        coded('INVALID_DOCUMENT', undefined, { errors: semantic }),
      );
    }
    return typed;
  }

  // ─── Content rules ────────────────────────────────────────────────

  /**
   * A quiz under Lamma's content rules (`src/content-policy`): what was
   * found, and its document with every ayah written as the mushaf writes it.
   */
  private policyOf(quiz: PolicyMeta, doc?: QuizDocument) {
    const result = checkContent(
      {
        doc,
        title: quiz.title,
        description: quiz.description,
        tags: quiz.tags,
        quranic: isQuranicCategory(quiz.category?.slug, quiz.subcategory?.slug),
      },
      quranIndex(),
    );
    return { report: policyReport(result), doc: result.doc ?? doc };
  }

  /**
   * Throws 400 for the findings that stop a publish. `reviewed`: the quiz
   * goes to the admins' queue before any player sees it.
   */
  private assertPolicy(
    report: Pick<PolicyReport, 'violations'>,
    reviewed: boolean,
  ) {
    const refused = refusedViolations(report, reviewed);
    if (refused.length)
      throw new BadRequestException(
        coded('CONTENT_POLICY', undefined, { errors: refused }),
      );
  }

  /**
   * A title, a description and tags are live the moment they are saved, with
   * no publish and no review between: anything certain is refused here.
   */
  private assertMetaPolicy({ title, description, tags }: QuizMeta) {
    // Only these three: a draft's document is reported, and judged at publish.
    const { blocked } = checkContent(
      { title, description, tags },
      quranIndex(),
    );
    this.assertPolicy(
      policyReport({ blocked, review: [], changes: [] }),
      false,
    );
  }

  /** The admins' notes of a quiz entering their queue: what the rules found, flagged when certain. */
  private reviewNotesOf(report: PolicyReport): Prisma.InputJsonValue {
    const policy = policyNotes(report, new Date());
    return {
      policy,
      ...(policyFlags(policy) && { verdict: 'flag' }),
    } as unknown as Prisma.InputJsonValue;
  }

  // ─── Studio: drafts and publishing ────────────────────────────────

  /** `asAdmin`: an admin making a house pack, which no studio flag holds back. */
  async createDraft(
    userId: string,
    dto: CreateQuizDto,
    opts: { asAdmin?: boolean } = {},
  ) {
    if (!opts.asAdmin && !this.flags.isEnabled('studio'))
      throw new ForbiddenException(coded('STUDIO_OFF'));
    this.assertMetaPolicy(dto);
    const doc = dto.doc
      ? this.validateDocumentLoose(dto.doc, dto.format)
      : emptyDocument(dto.format);
    const quiz = await this.prisma.quiz.create({
      data: {
        authorId: userId,
        title: dto.title,
        description: dto.description,
        lang: dto.lang ?? DEFAULT_LOCALE,
        format: dto.format,
        categoryId: dto.categoryId,
        subcategoryId: dto.subcategoryId,
        tags: dto.tags ?? [],
        difficulty: dto.difficulty ?? 'MEDIUM',
        itemCount: doc.items.length,
        versions: {
          create: {
            version: 1,
            doc: doc as unknown as Prisma.InputJsonValue,
            itemCount: doc.items.length,
          },
        },
      },
      select: QUIZ_CARD_SELECT,
    });
    return { ...quiz, draftVersion: 1, doc };
  }

  /** Drafts are saved even when semantically incomplete; only the schema shape is enforced. */
  private validateDocumentLoose(
    doc: unknown,
    format: QuizFormat,
  ): QuizDocument {
    const schemaErrors = this.schema.validate('quiz-document', doc);
    if (schemaErrors.length) {
      throw new BadRequestException(
        coded('INVALID_DOCUMENT', undefined, { errors: schemaErrors }),
      );
    }
    const typed = doc as QuizDocument;
    if (typed.format !== format) {
      throw new BadRequestException(
        coded('INVALID_DOCUMENT', undefined, {
          details: ['Document format does not match the quiz'],
        }),
      );
    }
    return typed;
  }

  private async editable(userId: string, quizId: string) {
    const quiz = await this.prisma.quiz.findUnique({
      where: { id: quizId },
      select: {
        id: true,
        authorId: true,
        format: true,
        status: true,
        draftVersion: true,
        publishedVersion: true,
        publishedAt: true,
        collaborators: { select: { userId: true } },
        ...POLICY_META_SELECT,
      },
    });
    if (!quiz || quiz.status === 'REMOVED')
      throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    const allowed =
      quiz.authorId === userId ||
      quiz.collaborators.some((c) => c.userId === userId);
    if (!allowed) throw new ForbiddenException(coded('QUIZ_ACCESS_DENIED'));
    return quiz;
  }

  async getDraft(userId: string, quizId: string) {
    const quiz = await this.editable(userId, quizId);
    const [card, version] = await Promise.all([
      this.prisma.quiz.findUnique({
        where: { id: quizId },
        select: QUIZ_CARD_SELECT,
      }),
      this.prisma.quizVersion.findUnique({
        where: { quizId_version: { quizId, version: quiz.draftVersion } },
      }),
    ]);
    const doc = (version?.doc ??
      emptyDocument(quiz.format)) as unknown as QuizDocument;
    return {
      ...card,
      draftVersion: quiz.draftVersion,
      doc,
      problems: validateDocumentSemantics(doc),
      policy: this.policyOf(quiz, doc).report,
    };
  }

  async updateDraft(userId: string, quizId: string, dto: UpdateDraftDto) {
    const quiz = await this.editable(userId, quizId);
    this.assertMetaPolicy({
      title: dto.title,
      description: dto.description,
      tags: dto.tags,
    });
    const doc = dto.doc
      ? this.validateDocumentLoose(dto.doc, quiz.format)
      : undefined;
    await this.prisma.$transaction(async (tx) => {
      await tx.quiz.update({
        where: { id: quizId },
        data: {
          ...(dto.title && { title: dto.title }),
          ...(dto.lang && { lang: dto.lang }),
          ...(dto.description !== undefined && {
            description: dto.description,
          }),
          ...(dto.categoryId !== undefined && { categoryId: dto.categoryId }),
          ...(dto.subcategoryId !== undefined && {
            subcategoryId: dto.subcategoryId,
          }),
          ...(dto.tags && { tags: dto.tags }),
          ...(dto.difficulty && { difficulty: dto.difficulty }),
          ...(dto.defaultModeId !== undefined && {
            defaultModeId: dto.defaultModeId,
          }),
          ...(doc &&
            quiz.publishedVersion === 0 && { itemCount: doc.items.length }),
        },
      });
      if (doc) {
        await tx.quizVersion.upsert({
          where: { quizId_version: { quizId, version: quiz.draftVersion } },
          update: {
            doc: doc as unknown as Prisma.InputJsonValue,
            itemCount: doc.items.length,
          },
          create: {
            quizId,
            version: quiz.draftVersion,
            doc: doc as unknown as Prisma.InputJsonValue,
            itemCount: doc.items.length,
          },
        });
      }
    });
    return this.getDraft(userId, quizId);
  }

  /**
   * The draft a publish freezes, checked in full. The document comes back
   * with its ayahs vowelled; a quiz that names Israel never gets this far.
   */
  private async publishableDraft(
    quiz: {
      id: string;
      format: QuizFormat;
      draftVersion: number;
    } & PolicyMeta,
  ) {
    const version = await this.prisma.quizVersion.findUnique({
      where: {
        quizId_version: { quizId: quiz.id, version: quiz.draftVersion },
      },
    });
    if (!version) throw new BadRequestException(coded('NOTHING_TO_PUBLISH'));
    const written = this.validateDocument(version.doc, quiz.format);
    // The schema already demands one item; extras alone leave nothing to
    // score and a live match refuses them with the same code.
    if (!written.items.some((i) => !i.extra))
      throw new BadRequestException(coded('QUIZ_HAS_NO_ITEMS'));
    const { report, doc } = this.policyOf(quiz, written);
    this.assertPolicy(report, true);
    return { version, doc: doc!, report };
  }

  /** Freezes the draft as the published version and opens the next draft. */
  private async commitPublish(
    quiz: { id: string; draftVersion: number; publishedAt: Date | null },
    versionId: string,
    doc: QuizDocument,
    status: QuizStatus,
    goesPublic: boolean,
    report: PolicyReport,
  ) {
    const keys = computeAnswerKeys(doc);
    const next = quiz.draftVersion + 1;
    await this.prisma.$transaction([
      this.prisma.quizVersion.update({
        where: { id: versionId },
        data: {
          doc: doc as unknown as Prisma.InputJsonValue,
          answerKeys: keys as unknown as Prisma.InputJsonValue,
          publishedAt: new Date(),
          itemCount: doc.items.length,
        },
      }),
      this.prisma.quizVersion.create({
        data: {
          quizId: quiz.id,
          version: next,
          doc: doc as unknown as Prisma.InputJsonValue,
          itemCount: doc.items.length,
        },
      }),
      this.prisma.quiz.update({
        where: { id: quiz.id },
        data: {
          status,
          publishedVersion: quiz.draftVersion,
          draftVersion: next,
          itemCount: doc.items.length,
          estimatedSeconds: estimateSeconds(doc),
          ...(!quiz.publishedAt && goesPublic && { publishedAt: new Date() }),
          // The notes of the version before say nothing of this one; the AI
          // pre-review adds its own beside these.
          ...(status === 'REVIEW' && {
            reviewNotes: this.reviewNotesOf(report),
          }),
        },
      }),
    ]);
  }

  async publish(userId: string, quizId: string, visibility?: QuizVisibility) {
    const quiz = await this.editable(userId, quizId);
    const { version, doc, report } = await this.publishableDraft(quiz);

    // A private pack is published for its author's rooms only: no review, no
    // quota and no publishedAt (that date marks going public).
    const goPrivate =
      quiz.status === 'PRIVATE' ||
      (visibility === 'private' && quiz.status === 'DRAFT');
    if (!goPrivate) await this.assertUndressed(quizId);
    if (goPrivate && quiz.status === 'DRAFT')
      await this.assertPrivateRoom(userId);
    else if (!goPrivate && !quiz.publishedAt)
      await this.assertPublishQuota(userId);

    // A player's quiz is listed only once an admin approves it: a first public
    // publish waits in REVIEW, and so does a new version of a LAB quiz, whose
    // approval covered the old questions. Curated quizzes keep their status.
    let status: QuizStatus = quiz.status;
    if (goPrivate) status = 'PRIVATE';
    else if (
      quiz.status === 'DRAFT' ||
      quiz.status === 'REVIEW' ||
      quiz.status === 'LAB'
    )
      status = (await this.listsWithoutReview(userId)) ? 'LAB' : 'REVIEW';

    this.assertPolicy(report, status === 'REVIEW');
    await this.commitPublish(quiz, version.id, doc, status, !goPrivate, report);
    // A dressed pack may have new pictures in this version.
    if (goPrivate) await this.occasions.seal(quizId);
    if (!goPrivate)
      void this.gamification.onPublish(userId).catch(() => undefined);
    if (status === 'REVIEW')
      await this.queuePreReview(quizId, quiz.draftVersion);
    return this.getPublic(quizId, userId);
  }

  /**
   * An admin publishes any quiz's draft with the status they chose: no
   * review, no quota, the author kept. Publishing as LAB keeps a pick the
   * quiz already has; picks are added and taken away by curation.
   */
  async publishAsAdmin(
    quizId: string,
    status: Extract<QuizStatus, 'LAB' | 'UNLISTED' | 'PRIVATE'>,
  ) {
    const quiz = await this.prisma.quiz.findUnique({
      where: { id: quizId },
      select: {
        id: true,
        format: true,
        status: true,
        draftVersion: true,
        publishedAt: true,
        ...POLICY_META_SELECT,
      },
    });
    if (!quiz || quiz.status === 'REMOVED')
      throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    if (status !== 'PRIVATE') await this.assertUndressed(quizId);
    const { version, doc, report } = await this.publishableDraft(quiz);
    // Nobody reads a quiz after the admin who publishes it.
    this.assertPolicy(report, false);
    const picked =
      quiz.status === 'CURATOR_PICK' ||
      quiz.status === 'EDITOR_PICK' ||
      quiz.status === 'FEATURED';
    const next: QuizStatus = status === 'LAB' && picked ? quiz.status : status;
    await this.commitPublish(
      quiz,
      version.id,
      doc,
      next,
      next !== 'PRIVATE',
      report,
    );
    return {
      id: quiz.id,
      previousStatus: quiz.status,
      status: next,
      publishedVersion: quiz.draftVersion,
    };
  }

  /** Only an admin's own quizzes skip the admins' review. */
  private async listsWithoutReview(userId: string): Promise<boolean> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { isAdmin: true },
    });
    return user?.isAdmin === true;
  }

  /** The AI reads a quiz waiting for the admins and leaves them notes. */
  private async queuePreReview(quizId: string, version: number) {
    if (!this.flags.isEnabled('ai_pre_review') || !this.ai.isAvailable())
      return;
    await this.queues.add(
      QUEUES.PRE_REVIEW,
      'review',
      { quizId, version },
      { jobId: `prereview-${quizId}-${version}` },
    );
  }

  /**
   * Private (the author's rooms only) or public (listed once an admin
   * approves it). Going public counts against the monthly quota like a first
   * publish; a quiz the curators picked, or moderation hid, keeps its status.
   */
  async setVisibility(
    userId: string,
    quizId: string,
    visibility: QuizVisibility,
  ) {
    const quiz = await this.editable(userId, quizId);
    if (quiz.publishedVersion === 0)
      throw new BadRequestException(coded('NOTHING_TO_PUBLISH'));
    if (quiz.status === 'UNLISTED' || quiz.status === 'REMOVED')
      throw new ForbiddenException(coded('QUIZ_MODERATED'));
    if (visibility === 'private') {
      if (quiz.status === 'PRIVATE') return this.getPublic(quizId, userId);
      if (quiz.status !== 'LAB' && quiz.status !== 'REVIEW')
        throw new ForbiddenException(coded('QUIZ_CURATED'));
      await this.assertPrivateRoom(userId);
      await this.prisma.quiz.update({
        where: { id: quizId },
        data: { status: 'PRIVATE' },
      });
      return this.getPublic(quizId, userId);
    }
    if (quiz.status !== 'PRIVATE') return this.getPublic(quizId, userId);
    await this.assertUndressed(quizId);
    if (!quiz.publishedAt) await this.assertPublishQuota(userId);
    const status: QuizStatus = (await this.listsWithoutReview(userId))
      ? 'LAB'
      : 'REVIEW';
    // A pack published before a rule existed is read again on its way out.
    const live = await this.prisma.quizVersion.findUnique({
      where: { quizId_version: { quizId, version: quiz.publishedVersion } },
      select: { doc: true },
    });
    const { report } = this.policyOf(
      quiz,
      live?.doc as unknown as QuizDocument | undefined,
    );
    this.assertPolicy(report, status === 'REVIEW');
    await this.prisma.quiz.update({
      where: { id: quizId },
      data: {
        status,
        ...(!quiz.publishedAt && { publishedAt: new Date() }),
        ...(status === 'REVIEW' && {
          reviewNotes: this.reviewNotesOf(report),
        }),
      },
    });
    void this.gamification.onPublish(userId).catch(() => undefined);
    if (status === 'REVIEW')
      await this.queuePreReview(quizId, quiz.publishedVersion);
    return this.getPublic(quizId, userId);
  }

  /** A pack dressed for somebody's day shows their pictures: it never goes public. */
  private async assertUndressed(quizId: string) {
    if (await this.occasions.kitOf(quizId))
      throw new ForbiddenException(coded('OCCASION_PRIVATE_ONLY'));
  }

  private async assertPrivateRoom(userId: string) {
    const kept = await this.prisma.quiz.count({
      where: { authorId: userId, status: 'PRIVATE' },
    });
    if (kept >= PRIVATE_QUIZ_CAP) {
      recordServerEvent(this.prisma, 'private_pack_cap', userId, {
        limit: PRIVATE_QUIZ_CAP,
      });
      throw new ForbiddenException(
        coded('PRIVATE_QUIZ_CAP', { limit: PRIVATE_QUIZ_CAP }),
      );
    }
  }

  private async assertPublishQuota(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { trustLevel: true, isAdmin: true, isGuest: true },
    });
    if (!user) throw new ForbiddenException(coded('FORBIDDEN'));
    if (user.isGuest) throw new ForbiddenException(coded('GUEST_RESTRICTED'));
    if (user.isAdmin) return;
    const limit = MONTHLY_PUBLISH_LIMIT[Math.min(user.trustLevel, 3)] ?? 5;
    const monthStart = new Date();
    monthStart.setUTCDate(1);
    monthStart.setUTCHours(0, 0, 0, 0);
    const used = await this.prisma.quiz.count({
      where: { authorId: userId, publishedAt: { gte: monthStart } },
    });
    if (used >= limit) {
      throw new ForbiddenException(coded('PUBLISH_QUOTA', { limit }));
    }
  }

  async mine(userId: string, q?: string) {
    const term = searchTerm(q);
    const where: Prisma.QuizWhereInput = {
      OR: [{ authorId: userId }, { collaborators: { some: { userId } } }],
      status: { not: 'REMOVED' },
      ...(term && { title: { contains: term, mode: 'insensitive' } }),
    };
    return this.prisma.quiz.findMany({
      where,
      select: QUIZ_CARD_SELECT,
      orderBy: { updatedAt: 'desc' },
      take: 200,
    });
  }

  async remove(userId: string, quizId: string) {
    const quiz = await this.editable(userId, quizId);
    if (quiz.authorId !== userId)
      throw new ForbiddenException(coded('NOT_QUIZ_AUTHOR'));
    await this.prisma.quiz.update({
      where: { id: quizId },
      data: { status: 'REMOVED', removedAt: new Date() },
    });
    await this.occasions.removePictures(quizId);
    return { removed: true };
  }

  // ─── Public reads ─────────────────────────────────────────────────

  async list(q: ListQuizzesQuery) {
    const limit = q.limit ?? 20;
    const where: Prisma.QuizWhereInput = {
      status: q.sort === 'featured' ? 'FEATURED' : { in: PUBLIC_STATUSES },
      ...(q.lang && { lang: q.lang }),
      ...(q.format && { format: q.format }),
      ...(q.categoryId && { categoryId: q.categoryId }),
      ...(q.subcategoryId && { subcategoryId: q.subcategoryId }),
      ...(q.formats?.length && { format: { in: q.formats } }),
      ...(q.tag && { tags: { has: q.tag } }),
      // Tags are free text: only a real question bank lists as a topic.
      ...(q.tag === TOPIC_TAG && { drawCount: { not: null } }),
      ...(q.authorId && { authorId: q.authorId }),
      ...(q.premium !== undefined && { isPremium: q.premium }),
      ...(q.bank !== undefined &&
        q.tag !== TOPIC_TAG && {
          drawCount: q.bank ? { not: null } : null,
        }),
      // NOT IN drops a NULL username, and most players never pick one.
      ...(q.source === 'community' && {
        author: {
          OR: [{ username: null }, { username: { notIn: HOUSE_USERNAMES } }],
        },
      }),
      ...(q.difficulty && {
        difficulty: { in: contentDifficultiesFor(q.difficulty) },
      }),
    };
    const orderBy: Prisma.QuizOrderByWithRelationInput[] =
      q.sort === 'popular'
        ? [{ plays: 'desc' }, { id: 'asc' }]
        : q.sort === 'rating'
          ? [{ ratingSum: 'desc' }, { id: 'asc' }]
          : q.sort === 'featured'
            ? [{ featuredAt: 'desc' }, { id: 'asc' }]
            : [{ publishedAt: 'desc' }, { id: 'asc' }];
    const items = await this.prisma.quiz.findMany({
      where,
      select: QUIZ_CARD_SELECT,
      orderBy,
      take: limit + 1,
      ...(q.cursor && { cursor: { id: q.cursor }, skip: 1 }),
    });
    const hasMore = items.length > limit;
    const page = hasMore ? items.slice(0, limit) : items;
    return {
      items: page,
      nextCursor: hasMore ? page[page.length - 1].id : null,
    };
  }

  /**
   * Public view: card + sanitized published document + answer keys + compatible modes.
   * A question bank returns one round of its pool instead of the document,
   * of `opts.level` when the reader names one.
   */
  async getPublic(
    quizId: string,
    userId?: string,
    opts: {
      tokenExpired?: boolean;
      level?: DifficultyLevel;
      /** The round of a dare: these questions of this version, none dealt. */
      round?: { version: number; itemIds: string[] };
    } = {},
  ) {
    const quiz = await this.cardOf(quizId);
    if (!quiz || quiz.status === 'REMOVED')
      throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    const isOwner = userId !== undefined && quiz.author.id === userId;
    if (
      !PUBLIC_STATUSES.includes(quiz.status) &&
      !isOwner &&
      !this.openGame(quiz)
    ) {
      // UNLISTED is also the moderation hide for creators' quizzes: only the AI
      // author's quizzes open through a pack grant.
      const granted =
        userId !== undefined &&
        quiz.status === 'UNLISTED' &&
        quiz.author.username === LAMMA_AI_USERNAME &&
        (await this.packGrant(quizId, userId));
      if (!granted) throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    }
    if (quiz.publishedVersion === 0) {
      return {
        ...quiz,
        locked: false,
        doc: null,
        answerKeys: null,
        modes: await this.modesFor(quiz),
        myBest: null,
        bank: null,
      };
    }
    // As for a bank below: read as a stranger, a paying player would be shown a lock.
    if (quiz.isPremium && !userId && opts.tokenExpired)
      throw new UnauthorizedException(coded('UNAUTHORIZED'));
    // A premium pack shows its card to everyone and its questions to a plan
    // that has them: nothing a play could be made of leaves here.
    if (await this.premiumLocked(quiz.isPremium, quiz.author.id, userId)) {
      return {
        ...quiz,
        locked: true,
        doc: null,
        answerKeys: null,
        modes: await this.modesFor(quiz),
        myBest: null,
        preload: [],
        bank: null,
      };
    }
    const version = await this.prisma.quizVersion.findUnique({
      where: {
        quizId_version: {
          quizId,
          version: opts.round?.version ?? quiz.publishedVersion,
        },
      },
      select: { doc: true, answerKeys: true, version: true },
    });
    if (!version) throw new NotFoundException(coded('QUIZ_VERSION_NOT_FOUND'));
    const full = version.doc as unknown as QuizDocument;
    const bankQuiz = opts.round ? null : this.bankQuiz(quiz);
    // The app treats an expired token as "refresh and ask again" only on a
    // 401; read as a stranger it would be dealt a round no play can match.
    if (bankQuiz && !userId && opts.tokenExpired)
      throw new UnauthorizedException(coded('UNAUTHORIZED'));
    const given = opts.round?.itemIds.length
      ? { itemIds: opts.round.itemIds, bank: null }
      : null;
    const round = !bankQuiz
      ? given
      : userId
        ? await this.bank.openRound(
            userId,
            bankQuiz,
            quiz.publishedVersion,
            full,
            opts.level,
          )
        : this.bank.anonymousRound(bankQuiz, full, opts.level);
    const myBestOf = () =>
      userId
        ? this.prisma.leaderboardEntry.findMany({
            where: { quizId, userId },
            select: { modeId: true, bestScore: true, bestTimeMs: true },
          })
        : Promise.resolve([]);
    if (round && !round.itemIds.length) {
      const [modes, myBest] = await Promise.all([
        this.modesFor(quiz),
        myBestOf(),
      ]);
      return {
        ...quiz,
        locked: false,
        doc: null,
        answerKeys: null,
        modes,
        myBest,
        preload: [],
        bank: round.bank,
      };
    }
    const doc = sanitizeDocument(
      round ? roundDocument(full, round.itemIds) : full,
    );
    const [modes, myBest, preload] = await Promise.all([
      this.modesFor(quiz),
      myBestOf(),
      this.media.manifestFor(doc),
    ]);
    return {
      ...quiz,
      // The version a play of this document names.
      publishedVersion: version.version,
      locked: false,
      doc,
      answerKeys: round
        ? roundKeys(version.answerKeys, round.itemIds)
        : version.answerKeys,
      modes,
      myBest,
      preload,
      bank: round?.bank ?? null,
    };
  }

  /**
   * A premium pack is closed to a viewer whose plan lacks `premiumPacks`; its
   * author always opens it.
   */
  private async premiumLocked(
    isPremium: boolean,
    authorId: string,
    userId?: string,
  ): Promise<boolean> {
    if (!isPremium) return false;
    if (!userId) return true;
    if (authorId === userId) return false;
    return !(await this.entitlements.has(userId, 'premiumPacks'));
  }

  private async assertPremiumAccess(
    quiz: { isPremium: boolean; authorId: string },
    userId: string,
  ) {
    if (await this.premiumLocked(quiz.isPremium, quiz.authorId, userId))
      throw new ForbiddenException(coded('PREMIUM_REQUIRED'));
  }

  private bankQuiz(quiz: {
    id: string;
    difficulty: Difficulty;
    drawCount: number | null;
    status: QuizStatus;
    tags: string[];
  }): BankQuiz | null {
    return quiz.drawCount
      ? {
          id: quiz.id,
          difficulty: quiz.difficulty,
          drawCount: quiz.drawCount,
          ...(gameOf(quiz) && { endless: true }),
        }
      : null;
  }

  /** The game a quiz is the pack of, while that game is on. */
  private openGame(quiz: {
    drawCount: number | null;
    status: QuizStatus;
    tags: string[];
  }): GameDef | null {
    const game = gameOf(quiz);
    return game && this.flags.isExplicitlyEnabled(game.flag) ? game : null;
  }

  /** A quiz as the lists show it, whatever its status; null when there is none. */
  cardOf(quizId: string) {
    return this.prisma.quiz.findUnique({
      where: { id: quizId },
      select: QUIZ_CARD_SELECT,
    });
  }

  /**
   * Whether a round of this quiz can be sent to anyone with the link: what is
   * open to everybody, and no premium pack, which most could not open.
   */
  mayDare(quiz: {
    drawCount: number | null;
    status: QuizStatus;
    tags: string[];
    isPremium: boolean;
  }): boolean {
    return (
      !quiz.isPremium &&
      (PUBLIC_STATUSES.includes(quiz.status) || !!this.openGame(quiz))
    );
  }

  /** The modes a quiz can be played in: a game's pack has its game's only. */
  private async modesFor(quiz: {
    format: QuizFormat;
    drawCount: number | null;
    status: QuizStatus;
    tags: string[];
  }) {
    const game = this.openGame(quiz);
    return game
      ? [await this.modes.getBySlugOrId(game.modeSlug)]
      : this.modes.list(quiz.format);
  }

  // ─── Play ─────────────────────────────────────────────────────────

  /** True when the user received this quiz in one of their AI packs. */
  private async packGrant(quizId: string, userId: string): Promise<boolean> {
    const grant = await this.prisma.aiPackItem.findFirst({
      where: { quizId, pack: { userId } },
      select: { id: true },
    });
    return !!grant;
  }

  private async loadForPlay(quizId: string, version: number) {
    const quiz = await this.prisma.quiz.findUnique({
      where: { id: quizId },
      select: {
        id: true,
        status: true,
        format: true,
        difficulty: true,
        publishedVersion: true,
        authorId: true,
        drawCount: true,
        isPremium: true,
        tags: true,
      },
    });
    if (!quiz || quiz.status === 'REMOVED')
      throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    const row = await this.prisma.quizVersion.findUnique({
      where: { quizId_version: { quizId, version } },
      select: { doc: true, publishedAt: true },
    });
    if (!row) throw new NotFoundException(coded('QUIZ_VERSION_NOT_FOUND'));
    return {
      quiz,
      doc: row.doc as unknown as QuizDocument,
      published: !!row.publishedAt,
    };
  }

  async checkItem(userId: string, quizId: string, dto: CheckItemDto) {
    const { quiz, doc, published } = await this.loadForPlay(
      quizId,
      dto.version,
    );
    if (!published && quiz.authorId !== userId)
      throw new NotFoundException(coded('QUIZ_VERSION_NOT_FOUND'));
    await this.assertPremiumAccess(quiz, userId);
    const item = doc.items.find((i) => i.id === dto.itemId);
    if (!item) throw new NotFoundException(coded('ITEM_NOT_FOUND'));
    const mode = dto.modeId
      ? await this.modes.getBySlugOrId(dto.modeId)
      : await this.modes.getBySlugOrId('classic');
    const rules = this.modes.rulesOf(mode);
    const res = checkAnswer(
      doc,
      item,
      dto.payload as AnswerPayload,
      rules.tolerance,
    );
    return {
      ...res,
      reveal: revealFor(item),
      explanation: item.explanation ?? null,
    };
  }

  /** Builds (or rejects) the Bingo card for a play of this quiz under these rules. */
  private bingoCardFor(
    doc: QuizDocument,
    rules: ModeRules,
    cardSeed?: string,
  ): BingoCard | null {
    if (!rules.bingo.enabled) return null;
    const size = bingoSize((doc.pool ?? []).length, rules.bingo.size);
    if (!size) throw new BadRequestException(coded('BINGO_POOL_TOO_SMALL'));
    if (!cardSeed) throw new BadRequestException(coded('BINGO_CARD_REQUIRED'));
    const answers = doc.items
      .filter((i) => !i.extra)
      .map((i) => i.poolOptionId)
      .filter((id): id is string => !!id);
    return buildCard(
      cardSeed,
      size,
      answers,
      (doc.pool ?? []).map((o) => o.id),
    );
  }

  async bingoCard(userId: string, quizId: string, q: BingoCardQuery) {
    const version =
      q.version ??
      (
        await this.prisma.quiz.findUnique({
          where: { id: quizId },
          select: { publishedVersion: true },
        })
      )?.publishedVersion;
    if (!version) throw new NotFoundException(coded('QUIZ_NOT_PUBLISHED'));
    const { quiz, doc, published } = await this.loadForPlay(quizId, version);
    if (!published && quiz.authorId !== userId)
      throw new NotFoundException(coded('QUIZ_VERSION_NOT_FOUND'));
    await this.assertPremiumAccess(quiz, userId);
    const mode = await this.modes.getBySlugOrId(q.modeId);
    const rules = applyDifficulty(
      this.modes.rulesOf(mode),
      q.difficulty ?? 'MEDIUM',
    );
    if (!rules.bingo.enabled)
      throw new BadRequestException(coded('MODE_NOT_BINGO'));
    const cardSeed = randomBytes(12).toString('hex');
    const card = this.bingoCardFor(doc, rules, cardSeed);
    if (!card) throw new BadRequestException(coded('MODE_NOT_BINGO'));
    const pool = new Map((doc.pool ?? []).map((o) => [o.id, o]));
    return {
      cardSeed,
      size: card.size,
      cells: card.cells.map((id) => pool.get(id) ?? { id }),
      lineBonus: lineBonus(card.size, rules.scoring.basePoints),
    };
  }

  async submitPlay(userId: string, quizId: string, dto: SubmitPlayDto) {
    const { quiz, doc, published } = await this.loadForPlay(
      quizId,
      dto.version,
    );
    if (!published && quiz.authorId !== userId)
      throw new NotFoundException(coded('QUIZ_VERSION_NOT_FOUND'));
    if (quiz.status === 'PRIVATE' && quiz.authorId !== userId)
      throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    if (
      quiz.status === 'UNLISTED' &&
      quiz.authorId !== userId &&
      !this.openGame(quiz) &&
      !(await this.packGrant(quizId, userId))
    )
      throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    await this.assertPremiumAccess(quiz, userId);
    const mode = await this.modes.getBySlugOrId(dto.modeId);
    if (
      !mode.applicableFormats.includes(quiz.format) ||
      !playsGame(mode.slug, quiz)
    ) {
      throw new BadRequestException(coded('MODE_NOT_APPLICABLE'));
    }
    const difficulty = dto.difficulty ?? 'MEDIUM';
    const rules = applyDifficulty(this.modes.rulesOf(mode), difficulty);
    if (rules.party.enabled || isTeamPlay(rules))
      throw new BadRequestException(coded('MODE_LIVE_ONLY'));
    const card = this.bingoCardFor(doc, rules, dto.cardSeed);
    const marked = new Set<string>();
    let bingoLines = 0;
    let bingoBonus = 0;
    let bingoAtItem: number | null = null;
    const byId = new Map(doc.items.map((i) => [i.id, i]));
    const seen = new Set<string>();
    const scored: PlayScoreItem[] = [];
    const perItemTimeMs =
      rules.timer.kind === 'perItem' ? rules.timer.seconds * 1000 : undefined;
    let wrongs = 0;
    let stopped = false;
    let answeredMs = 0;
    const results: Array<{
      itemId: string;
      isCorrect: boolean;
      closeness: number;
      reveal: unknown;
      payload: unknown;
    }> = [];

    for (const a of dto.answers) {
      // Items after a minefield / sudden-death stop count as unanswered.
      if (stopped) break;
      if (seen.has(a.itemId))
        throw new BadRequestException(
          coded('DUPLICATE_ANSWER', { itemId: a.itemId }),
        );
      const item = byId.get(a.itemId);
      if (!item)
        throw new BadRequestException(
          coded('UNKNOWN_ITEM', { itemId: a.itemId }),
        );
      seen.add(a.itemId);
      const check = checkAnswer(
        doc,
        item,
        a.payload as AnswerPayload,
        rules.tolerance,
      );
      if (!check.isCorrect) {
        wrongs += 1;
        if (
          (rules.minefield.enabled && wrongs >= rules.minefield.lives) ||
          rules.suddenDeath
        )
          stopped = true;
      } else if (
        card &&
        item.poolOptionId &&
        card.cells.includes(item.poolOptionId)
      ) {
        marked.add(item.poolOptionId);
        const lines = countLines(card, marked);
        if (lines > bingoLines) {
          bingoBonus +=
            (lines - bingoLines) *
            lineBonus(card.size, rules.scoring.basePoints);
          bingoLines = lines;
          // The first full line ends the play; later items count as unanswered.
          if (bingoAtItem === null) {
            bingoAtItem = scored.length + 1;
            stopped = true;
          }
        }
      }
      const latencyMs = Math.min(
        Math.max(a.latencyMs, MIN_ANSWER_MS),
        perItemTimeMs ?? Number.POSITIVE_INFINITY,
      );
      answeredMs += latencyMs;
      scored.push({
        itemId: item.id,
        isCorrect: check.isCorrect,
        closeness: check.closeness,
        latencyMs,
        difficulty: itemDifficulty(item, quiz.difficulty),
        wager: a.wager,
        extra: item.extra,
      });
      results.push({
        itemId: item.id,
        isCorrect: check.isCorrect,
        closeness: check.closeness,
        reveal: revealFor(item),
        payload: a.payload,
      });
    }
    // A question bank is played a round at a time: the play is scored
    // against the round it answers, not against the whole pool.
    const bankQuiz = this.bankQuiz(quiz);
    const answeredIds = dto.answers.map((a) => a.itemId);
    const dare = dto.dare
      ? await this.dares.ofPlay(dto.dare, {
          quizId,
          version: dto.version,
          modeId: mode.id,
          difficulty,
          itemIds: answeredIds,
        })
      : null;
    const round: RoundMatch | null = !bankQuiz
      ? null
      : dare
        ? { kind: 'none', itemIds: dare.itemIds }
        : await this.bank.resolvePlay(
            userId,
            bankQuiz,
            dto.version,
            answeredIds,
          );
    const played: Item[] = round
      ? round.itemIds.flatMap((id) => byId.get(id) ?? [])
      : doc.items;
    // Unanswered (non-extra) items still count toward the total.
    for (const item of played) {
      if (!seen.has(item.id) && !item.extra) {
        scored.push({
          itemId: item.id,
          isCorrect: false,
          latencyMs: 0,
          difficulty: itemDifficulty(item, quiz.difficulty),
          extra: false,
        });
      }
    }
    // A round the server did not deal is still a whole round: the questions
    // it cannot name count as missed, so answering only the easy ones pays nothing.
    if (bankQuiz && round?.kind === 'none')
      for (let i = scored.length; i < bankQuiz.drawCount; i++)
        scored.push({
          itemId: `${UNPLACED_ITEM}${i}`,
          isCorrect: false,
          latencyMs: 0,
          difficulty: quiz.difficulty,
          extra: false,
        });
    const roundLength = scored.length;
    const score = scorePlay(scored, rules, perItemTimeMs);
    if (card) {
      score.score += bingoBonus;
      score.maxScore += lineBonus(card.size, rules.scoring.basePoints);
    }
    // The play lasted at least as long as its answers took and, under a
    // per-item timer, no longer than every item timing out.
    const durationMs = Math.min(
      Math.max(dto.durationMs, answeredMs),
      perItemTimeMs
        ? perItemTimeMs * (round ? roundLength : doc.items.length)
        : Number.POSITIVE_INFINITY,
    );
    const finished = dto.finished ?? true;
    const pct = score.total ? (score.correct / score.total) * 100 : 0;
    const xp = Math.min(200, Math.max(0, Math.round(score.score / 50)));

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { isGuest: true, country: true },
    });
    // With one clock for the whole quiz, time out of the app is time to look
    // answers up; a per-item timer has already cost the player the question.
    const lookedAway = dto.leftApp === true && !perItemTimeMs;
    const mayRank =
      !!user &&
      !user.isGuest &&
      published &&
      finished &&
      !dto.gaveUp &&
      !lookedAway;

    // The Daily Dose counts once a day, in whichever language it was played;
    // a later Daily play that day is an ordinary one.
    let context = dto.context ?? 'SOLO';
    if (context === 'DAILY') {
      const dayStart = new Date();
      dayStart.setUTCHours(0, 0, 0, 0);
      const earlier = await this.prisma.quizPlay.findFirst({
        where: { userId, context: 'DAILY', createdAt: { gte: dayStart } },
        select: { id: true },
      });
      if (earlier) context = 'SOLO';
    }

    const play = await this.prisma.$transaction(async (tx) => {
      // First in the transaction: the row lock decides which of two sends of
      // one play closes the round, and only that one ranks.
      const closing = round
        ? await this.bank.closeRound(tx, userId, quizId, round)
        : null;
      const ranks = mayRank && (!closing || closing.closed);
      const created = await tx.quizPlay.create({
        data: {
          quizId,
          quizVersion: dto.version,
          modeId: mode.id,
          userId,
          score: score.score,
          maxScore: score.maxScore,
          correct: score.correct,
          total: score.total,
          durationMs,
          finished,
          gaveUp: dto.gaveUp ?? false,
          leftApp: dto.leftApp ?? false,
          answers: results as unknown as Prisma.InputJsonValue,
          context,
          difficulty,
        },
        select: { id: true },
      });
      const q = await tx.quiz.findUnique({
        where: { id: quizId },
        select: { plays: true, avgScorePct: true },
      });
      const plays = (q?.plays ?? 0) + 1;
      const avg = ((q?.avgScorePct ?? 0) * (plays - 1) + pct) / plays;
      await tx.quiz.update({
        where: { id: quizId },
        data: {
          plays: { increment: 1 },
          finishes: finished ? { increment: 1 } : undefined,
          avgScorePct: avg,
        },
      });
      await tx.mode.update({
        where: { id: mode.id },
        data: { plays: { increment: 1 } },
      });
      if (xp > 0)
        await tx.user.update({
          where: { id: userId },
          data: { xp: { increment: xp } },
        });
      if (ranks) {
        const existing = await tx.leaderboardEntry.findUnique({
          where: { quizId_modeId_userId: { quizId, modeId: mode.id, userId } },
        });
        const better =
          !existing ||
          score.score > existing.bestScore ||
          (score.score === existing.bestScore &&
            (existing.bestTimeMs ?? Infinity) > durationMs);
        if (better) {
          await tx.leaderboardEntry.upsert({
            where: {
              quizId_modeId_userId: { quizId, modeId: mode.id, userId },
            },
            update: {
              bestScore: score.score,
              bestTimeMs: durationMs,
              country: user?.country ?? null,
            },
            create: {
              quizId,
              modeId: mode.id,
              userId,
              bestScore: score.score,
              bestTimeMs: durationMs,
              country: user?.country ?? null,
            },
          });
        }
      }
      const answer =
        dare && this.dares.counts(dare, userId)
          ? await tx.dareAnswer.createMany(
              this.dares.answerRow(dare.id, userId, {
                playId: created.id,
                score: score.score,
                correct: score.correct,
                total: score.total,
                ms: durationMs,
              }),
            )
          : null;
      return {
        id: created.id,
        ranks,
        seen: closing?.seen ?? null,
        answered: !!answer?.count,
      };
    });
    if (dare && play.answered) this.dares.announce(dare, userId, score.score);

    let rank: number | null = null;
    if (play.ranks) {
      const own = await this.prisma.leaderboardEntry.findUnique({
        where: { quizId_modeId_userId: { quizId, modeId: mode.id, userId } },
      });
      if (own) rank = await this.rankOf({ quizId, modeId: mode.id }, own);
    }

    if (dto.packId)
      await this.prisma.aiPackItem
        .updateMany({
          where: { quizId, pack: { id: dto.packId, userId } },
          data: { playedAt: new Date() },
        })
        .catch(() => undefined);

    const progress = await this.gamification
      .onPlay(userId, !!user?.isGuest, {
        quizId,
        score: score.score,
        maxScore: score.maxScore,
        correct: score.correct,
        total: score.total,
        finished,
        xp,
        context,
      })
      .catch(() => null);

    return {
      playId: play.id,
      bingo: card
        ? {
            size: card.size,
            cells: card.cells,
            marked: [...marked],
            lines: bingoLines,
            bingoAtItem,
            bonus: bingoBonus,
          }
        : null,
      score: score.score,
      maxScore: score.maxScore,
      correct: score.correct,
      total: score.total,
      bestStreak: score.bestStreak,
      xpAwarded: xp,
      rank,
      progress,
      // `DaresService` asks the same again when the dare is made.
      canDare:
        this.dares.on &&
        finished &&
        !dto.gaveUp &&
        !dto.leftApp &&
        score.score > 0 &&
        !card &&
        this.mayDare(quiz) &&
        (!round ||
          !!roundOfPlay(
            [...seen],
            score.total,
            round.kind === 'none' && !dare ? null : round.itemIds,
          )),
      perItem: score.perItem
        .filter((p) => !p.itemId.startsWith(UNPLACED_ITEM))
        .map((p) => ({
          ...p,
          ...results.find((r) => r.itemId === p.itemId),
          explanation: byId.get(p.itemId)?.explanation ?? null,
        })),
      bank: bankQuiz
        ? {
            drawCount: bankQuiz.drawCount,
            ...this.bank.stateAfter(bankQuiz, doc, play.seen ?? {}),
          }
        : null,
    };
  }

  // ─── Collaborators ────────────────────────────────────────────────

  async collaborators(userId: string, quizId: string) {
    await this.editable(userId, quizId);
    const rows = await this.prisma.quizCollaborator.findMany({
      where: { quizId },
      include: {
        user: {
          select: { id: true, name: true, username: true, avatarUrl: true },
        },
      },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => ({ ...r.user, role: r.role, since: r.createdAt }));
  }

  async addCollaborator(
    userId: string,
    quizId: string,
    dto: AddCollaboratorDto,
  ) {
    const quiz = await this.editable(userId, quizId);
    if (quiz.authorId !== userId)
      throw new ForbiddenException(coded('NOT_QUIZ_AUTHOR'));
    if (!dto.userId && !dto.username)
      throw new BadRequestException(coded('COLLABORATOR_REF_REQUIRED'));
    const target = await this.prisma.user.findFirst({
      where: dto.userId ? { id: dto.userId } : { username: dto.username },
      select: { id: true, isGuest: true, isBanned: true },
    });
    if (!target || target.isGuest || target.isBanned)
      throw new NotFoundException(coded('USER_NOT_FOUND'));
    if (target.id === userId)
      throw new BadRequestException(coded('COLLABORATOR_IS_AUTHOR'));
    const count = await this.prisma.quizCollaborator.count({
      where: { quizId },
    });
    if (count >= 10) throw new BadRequestException(coded('COLLABORATOR_LIMIT'));
    await this.prisma.quizCollaborator.upsert({
      where: { quizId_userId: { quizId, userId: target.id } },
      update: { role: dto.role ?? 'CO_AUTHOR' },
      create: { quizId, userId: target.id, role: dto.role ?? 'CO_AUTHOR' },
    });
    return this.collaborators(userId, quizId);
  }

  async removeCollaborator(userId: string, quizId: string, targetId: string) {
    const quiz = await this.editable(userId, quizId);
    if (quiz.authorId !== userId && targetId !== userId)
      throw new ForbiddenException(coded('NOT_QUIZ_AUTHOR'));
    await this.prisma.quizCollaborator.deleteMany({
      where: { quizId, userId: targetId },
    });
    return { removed: true };
  }

  // ─── Version history ──────────────────────────────────────────────

  async versions(userId: string, quizId: string) {
    const quiz = await this.editable(userId, quizId);
    const rows = await this.prisma.quizVersion.findMany({
      where: { quizId },
      select: {
        version: true,
        itemCount: true,
        changelog: true,
        publishedAt: true,
        createdAt: true,
      },
      orderBy: { version: 'desc' },
    });
    return rows.map((r) => ({
      ...r,
      isDraft: r.version === quiz.draftVersion,
      isLive: r.version === quiz.publishedVersion,
    }));
  }

  async version(userId: string, quizId: string, version: number) {
    await this.editable(userId, quizId);
    const row = await this.prisma.quizVersion.findUnique({
      where: { quizId_version: { quizId, version } },
    });
    if (!row) throw new NotFoundException(coded('QUIZ_VERSION_NOT_FOUND'));
    return row;
  }

  /** Copies an older version's document into the current draft. */
  async restoreVersion(userId: string, quizId: string, version: number) {
    const quiz = await this.editable(userId, quizId);
    const row = await this.prisma.quizVersion.findUnique({
      where: { quizId_version: { quizId, version } },
      select: { doc: true, itemCount: true },
    });
    if (!row) throw new NotFoundException(coded('QUIZ_VERSION_NOT_FOUND'));
    if (version === quiz.draftVersion) return this.getDraft(userId, quizId);
    await this.prisma.quizVersion.upsert({
      where: { quizId_version: { quizId, version: quiz.draftVersion } },
      update: {
        doc: row.doc as Prisma.InputJsonValue,
        itemCount: row.itemCount,
        changelog: `Restored from v${version}`,
      },
      create: {
        quizId,
        version: quiz.draftVersion,
        doc: row.doc as Prisma.InputJsonValue,
        itemCount: row.itemCount,
        changelog: `Restored from v${version}`,
      },
    });
    return this.getDraft(userId, quizId);
  }

  // ─── Creator analytics ────────────────────────────────────────────

  async analytics(userId: string, quizId: string, q: AnalyticsQuery) {
    const quiz = await this.editable(userId, quizId);
    const days = q.days ?? 30;
    const since = new Date(Date.now() - days * 86_400_000);
    const detailed =
      !this.flags.isExplicitlyEnabled('subscription') ||
      (await this.entitlements.has(userId, 'creatorAnalytics'));
    const [card, totals, byContext, series, matches] = await Promise.all([
      this.prisma.quiz.findUnique({
        where: { id: quizId },
        select: {
          plays: true,
          finishes: true,
          avgScorePct: true,
          favoritesCount: true,
          ratingSum: true,
          ratingCount: true,
        },
      }),
      this.prisma.quizPlay.aggregate({
        where: { quizId, createdAt: { gte: since } },
        _count: { _all: true },
        _avg: { durationMs: true, score: true },
      }),
      this.prisma.quizPlay.groupBy({
        by: ['context'],
        where: { quizId, createdAt: { gte: since } },
        _count: { _all: true },
      }),
      this.prisma.$queryRaw<
        Array<{
          day: Date;
          plays: bigint;
          finishes: bigint;
          pct: number | null;
        }>
      >`
        SELECT date_trunc('day', "createdAt") AS day,
               count(*) AS plays,
               count(*) FILTER (WHERE finished) AS finishes,
               avg(CASE WHEN "maxScore" > 0 THEN score::float / "maxScore" END) AS pct
        FROM "QuizPlay"
        WHERE "quizId" = ${quizId} AND "createdAt" >= ${since}
        GROUP BY 1 ORDER BY 1`,
      this.prisma.match.count({
        where: { quizId, status: 'FINISHED', startedAt: { gte: since } },
      }),
    ]);
    const summary = {
      quizId,
      days,
      lifetime: card && {
        plays: card.plays,
        finishes: card.finishes,
        avgScorePct: card.avgScorePct,
        favorites: card.favoritesCount,
        rating: card.ratingCount
          ? Math.round((card.ratingSum / card.ratingCount) * 10) / 10
          : null,
        ratingCount: card.ratingCount,
      },
      window: {
        plays: totals._count._all,
        avgDurationMs: Math.round(totals._avg.durationMs ?? 0),
        avgScore: Math.round(totals._avg.score ?? 0),
        byContext: Object.fromEntries(
          byContext.map((c) => [c.context, c._count._all]),
        ),
        liveMatches: matches,
      },
      series: series.map((r) => ({
        day: r.day.toISOString().slice(0, 10),
        plays: Number(r.plays),
        finishes: Number(r.finishes),
        avgPct: r.pct === null ? null : Math.round(r.pct * 100),
      })),
    };
    if (!detailed)
      return { ...summary, items: null, locked: 'creatorAnalytics' as const };

    const version = await this.prisma.quizVersion.findUnique({
      where: {
        quizId_version: {
          quizId,
          version: quiz.publishedVersion || quiz.draftVersion,
        },
      },
      select: { doc: true },
    });
    const doc = version?.doc as unknown as QuizDocument | undefined;
    const plays = await this.prisma.quizPlay.findMany({
      where: { quizId, createdAt: { gte: since } },
      select: { answers: true, finished: true, gaveUp: true },
      orderBy: { createdAt: 'desc' },
      take: 2000,
    });
    const perItem = new Map<
      string,
      { shown: number; correct: number; wrong: Map<string, number> }
    >();
    for (const p of plays) {
      const results = (p.answers ?? []) as Array<{
        itemId: string;
        isCorrect: boolean;
        payload?: Record<string, unknown>;
      }>;
      for (const r of results) {
        const row = perItem.get(r.itemId) ?? {
          shown: 0,
          correct: 0,
          wrong: new Map<string, number>(),
        };
        row.shown += 1;
        if (r.isCorrect) row.correct += 1;
        else {
          const raw =
            r.payload?.text ??
            r.payload?.optionId ??
            r.payload?.regionId ??
            r.payload?.value ??
            r.payload?.emoji;
          const key =
            typeof raw === 'string'
              ? normalize(raw, DEFAULT_MATCH) || raw
              : typeof raw === 'number' || typeof raw === 'boolean'
                ? String(raw)
                : null;
          if (key) row.wrong.set(key, (row.wrong.get(key) ?? 0) + 1);
        }
        perItem.set(r.itemId, row);
      }
    }
    const items = (doc?.items ?? []).map((it) => {
      const row = perItem.get(it.id);
      return {
        itemId: it.id,
        prompt: it.prompt.text ?? null,
        answer: it.answer?.canonical ?? it.input.correctOptionId ?? null,
        shown: row?.shown ?? 0,
        correctRate:
          row && row.shown ? Math.round((row.correct / row.shown) * 100) : null,
        popularWrong: row
          ? [...row.wrong.entries()]
              .sort((a, b) => b[1] - a[1])
              .slice(0, 5)
              .map(([text, count]) => ({ text, count }))
          : [],
      };
    });
    const gaveUp = plays.filter((p) => p.gaveUp).length;
    const unfinished = plays.filter((p) => !p.finished).length;
    return {
      ...summary,
      completion: plays.length
        ? Math.round(
            ((plays.length - unfinished - gaveUp) / plays.length) * 100,
          )
        : null,
      gaveUpRate: plays.length
        ? Math.round((gaveUp / plays.length) * 100)
        : null,
      items,
      locked: null,
    };
  }

  // ─── AI referee ───────────────────────────────────────────────────

  /**
   * "I typed X, it should have counted." Exact and fuzzy matching first; the AI
   * judges the rest. An accepted alias is added to the live version for everyone.
   */
  async dispute(
    userId: string,
    quizId: string,
    dto: DisputeDto,
    locale: Locale = DEFAULT_LOCALE,
  ) {
    const dayKey = `dispute:${userId}:${new Date().toISOString().slice(0, 10)}`;
    const used = await this.redis.client.incr(dayKey);
    if (used === 1) await this.redis.client.expire(dayKey, 86_400);
    if (used > DISPUTES_PER_DAY)
      throw new ForbiddenException(coded('DISPUTE_LIMIT'));

    const meta = await this.prisma.quiz.findUnique({
      where: { id: quizId },
      select: {
        id: true,
        authorId: true,
        lang: true,
        publishedVersion: true,
        draftVersion: true,
        status: true,
      },
    });
    if (!meta || !meta.publishedVersion || meta.status === 'REMOVED')
      throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    const version = dto.version ?? meta.publishedVersion;
    const row = await this.prisma.quizVersion.findUnique({
      where: { quizId_version: { quizId, version } },
    });
    if (!row?.publishedAt)
      throw new NotFoundException(coded('QUIZ_VERSION_NOT_FOUND'));
    const doc = row.doc as unknown as QuizDocument;
    const item = doc.items.find((i) => i.id === dto.itemId);
    if (!item) throw new NotFoundException(coded('ITEM_NOT_FOUND'));
    if (!TEXT_INPUTS.includes(item.input.kind) || !item.answer)
      throw new BadRequestException(coded('NOT_TYPED'));
    const typed = dto.typed.trim();
    const opts = matchOptionsOf(doc);
    if (matchTyped(typed, item.answer, opts).matched)
      return {
        accepted: true,
        source: 'match' as const,
        alias: null,
        reason: t(locale, 'referee.already_accepted'),
      };

    let accepted = false;
    let source: 'fuzzy' | 'ai' | 'rules' = 'rules';
    let reason = t(locale, 'referee.no_match');
    let alias: string | null = null;
    if (matchTyped(typed, item.answer, { ...opts, fuzzy: true }).matched) {
      accepted = true;
      source = 'fuzzy';
      reason = t(locale, 'referee.near_miss');
      alias = typed;
    } else if (this.ai.isAvailable()) {
      try {
        const { data } = await this.ai.generateJson<{
          accepted: boolean;
          reason?: string;
          alias?: string;
        }>({
          system: REFEREE_SYSTEM,
          purpose: 'referee',
          user: JSON.stringify({
            quizLang: localeLabel(meta.lang),
            replyLang: localeLabel(locale),
            prompt: item.prompt.text ?? null,
            hint: item.hint ?? item.columns?.hint ?? null,
            explanation: item.explanation ?? null,
            canonical: item.answer.canonical,
            aliases: item.answer.aliases ?? [],
            typed,
          }),
          tier: 'light',
          maxTokens: 300,
          temperature: 0,
        });
        accepted = data.accepted === true;
        source = 'ai';
        reason =
          (data.reason ?? '').slice(0, 200) ||
          t(locale, accepted ? 'referee.accepted' : 'referee.rejected');
        alias = accepted ? data.alias?.trim() || typed : null;
      } catch (err) {
        this.logger.warn(`dispute AI skipped: ${(err as Error).message}`);
      }
    }
    // An answer players then see beside the question: it keeps the rules too.
    if (alias && checkContent({ title: alias }, quranIndex()).blocked.length) {
      accepted = false;
      source = 'rules';
      reason = t(locale, 'referee.rejected');
    }
    if (!accepted || !alias) {
      void this.audit.log({
        userId,
        action: 'quiz.dispute_rejected',
        resource: 'quiz',
        resourceId: quizId,
        metadata: { itemId: item.id, typed, source, reason },
      });
      return { accepted: false, source, alias: null, reason };
    }
    await this.addAlias(quizId, version, meta.draftVersion, item.id, alias);
    void this.audit.log({
      userId,
      action: 'quiz.alias_added',
      resource: 'quiz',
      resourceId: quizId,
      metadata: { itemId: item.id, typed, alias, source, reason },
    });
    return { accepted: true, source, alias, reason };
  }

  /** Adds an alias to the live version (recomputing its keys) and to the draft when the item still exists there. */
  private async addAlias(
    quizId: string,
    version: number,
    draftVersion: number,
    itemId: string,
    alias: string,
  ) {
    const [live, draft] = await Promise.all([
      this.prisma.quizVersion.findUnique({
        where: { quizId_version: { quizId, version } },
      }),
      this.prisma.quizVersion.findUnique({
        where: { quizId_version: { quizId, version: draftVersion } },
      }),
    ]);
    const patch = (row: typeof live) => {
      if (!row) return null;
      const d = JSON.parse(JSON.stringify(row.doc)) as QuizDocument;
      const it = d.items.find((i) => i.id === itemId);
      if (!it?.answer) return null;
      const aliases = it.answer.aliases ?? [];
      if (
        aliases.some(
          (a) =>
            normalize(a, DEFAULT_MATCH) === normalize(alias, DEFAULT_MATCH),
        )
      )
        return null;
      it.answer.aliases = [...aliases, alias];
      return d;
    };
    const liveDoc = patch(live);
    const draftDoc = draft && draft.version !== version ? patch(draft) : null;
    await this.prisma.$transaction([
      ...(liveDoc && live
        ? [
            this.prisma.quizVersion.update({
              where: { id: live.id },
              data: {
                doc: liveDoc as unknown as Prisma.InputJsonValue,
                answerKeys: computeAnswerKeys(
                  liveDoc,
                ) as unknown as Prisma.InputJsonValue,
              },
            }),
          ]
        : []),
      ...(draftDoc && draft
        ? [
            this.prisma.quizVersion.update({
              where: { id: draft.id },
              data: { doc: draftDoc as unknown as Prisma.InputJsonValue },
            }),
          ]
        : []),
    ]);
  }

  async leaderboard(quizId: string, q: LeaderboardQuery, userId?: string) {
    const quiz = await this.prisma.quiz.findUnique({
      where: { id: quizId },
      select: { id: true, status: true, defaultModeId: true, format: true },
    });
    if (!quiz || !PUBLIC_STATUSES.includes(quiz.status))
      throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    const mode = q.modeId
      ? await this.modes.getBySlugOrId(q.modeId)
      : await this.modes.getBySlugOrId(quiz.defaultModeId ?? 'classic');
    const limit = q.limit ?? 50;
    const me = userId
      ? await this.prisma.user.findUnique({
          where: { id: userId },
          select: { country: true },
        })
      : null;
    const where: Prisma.LeaderboardEntryWhereInput = {
      quizId,
      modeId: mode.id,
      ...(q.scope === 'country' && me?.country && { country: me.country }),
    };
    const entries = await this.prisma.leaderboardEntry.findMany({
      where,
      orderBy: LEADERBOARD_ORDER,
      take: limit,
      select: {
        userId: true,
        bestScore: true,
        bestTimeMs: true,
        country: true,
        user: { select: { name: true, username: true, avatarUrl: true } },
      },
    });
    let mine: {
      rank: number;
      bestScore: number;
      bestTimeMs: number | null;
    } | null = null;
    if (userId) {
      const own = await this.prisma.leaderboardEntry.findUnique({
        where: { quizId_modeId_userId: { quizId, modeId: mode.id, userId } },
      });
      if (own) {
        mine = {
          rank: await this.rankOf(where, own),
          bestScore: own.bestScore,
          bestTimeMs: own.bestTimeMs,
        };
      }
    }
    return {
      modeId: mode.id,
      entries: entries.map((e, i) => ({
        rank: i + 1,
        userId: e.userId,
        name: e.user.name,
        username: e.user.username,
        avatarUrl: e.user.avatarUrl,
        bestScore: e.bestScore,
        bestTimeMs: e.bestTimeMs,
        country: e.country,
      })),
      me: mine,
    };
  }

  /** 1-based place of `own` among the entries matching `where`, in LEADERBOARD_ORDER. */
  private async rankOf(
    where: Prisma.LeaderboardEntryWhereInput,
    own: Pick<
      LeaderboardEntry,
      'id' | 'bestScore' | 'bestTimeMs' | 'updatedAt'
    >,
  ) {
    const sameScore = { bestScore: own.bestScore };
    // Ascending order puts a missing time last, as Postgres does by default.
    const faster: Prisma.LeaderboardEntryWhereInput =
      own.bestTimeMs === null
        ? { bestTimeMs: { not: null } }
        : { bestTimeMs: { lt: own.bestTimeMs } };
    const sameTime = { bestTimeMs: own.bestTimeMs };
    const ahead = await this.prisma.leaderboardEntry.count({
      where: {
        AND: [
          where,
          {
            OR: [
              { bestScore: { gt: own.bestScore } },
              { ...sameScore, ...faster },
              { ...sameScore, ...sameTime, updatedAt: { lt: own.updatedAt } },
              {
                ...sameScore,
                ...sameTime,
                updatedAt: own.updatedAt,
                id: { lt: own.id },
              },
            ],
          },
        ],
      },
    });
    return ahead + 1;
  }

  async myPlays(userId: string, cursor?: string, limit = 20, q?: string) {
    const term = searchTerm(q);
    const where: Prisma.QuizPlayWhereInput = {
      userId,
      ...(term && {
        quiz: { title: { contains: term, mode: 'insensitive' } },
      }),
    };
    const rows = await this.prisma.quizPlay.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: limit + 1,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      select: {
        id: true,
        score: true,
        maxScore: true,
        correct: true,
        total: true,
        durationMs: true,
        finished: true,
        gaveUp: true,
        context: true,
        difficulty: true,
        createdAt: true,
        modeId: true,
        quiz: {
          select: {
            id: true,
            title: true,
            format: true,
            lang: true,
            coverMediaId: true,
            isPremium: true,
            categoryId: true,
            category: { select: CATEGORY_REF_SELECT },
          },
        },
      },
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return {
      items: page,
      nextCursor: hasMore ? page[page.length - 1].id : null,
    };
  }

  /** Difficulty fallback for items without one. */
  static defaultDifficulty(): Difficulty {
    return 'MEDIUM';
  }
}
