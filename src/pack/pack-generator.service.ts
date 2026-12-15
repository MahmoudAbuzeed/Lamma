import { Injectable, Logger } from '@nestjs/common';
import { AiPack, AiPackItemSource, Prisma, QuizFormat } from '@prisma/client';
import { Job } from 'bullmq';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AiService, AiUsage } from '../ai/ai.service';
import { QueueService } from '../queue/queue.service';
import { QUEUES } from '../queue/queue.constants';
import { JsonSchemaService } from '../common/schema/json-schema.service';
import { PushService } from '../push/push.service';
import { AuditService } from '../audit/audit.service';
import { PUBLIC_STATUSES, estimateSeconds } from '../quiz/quiz.service';
import {
  QuizDocument,
  computeAnswerKeys,
  validateDocumentSemantics,
} from '../quiz/quiz-document';
import { DRAFT_SYSTEM, draftUserPrompt } from '../studio/ai-draft.prompts';
import { coerceDraft, contentHash } from '../studio/draft-coerce';
import { hijriMonthDay } from '../gamification/badge.service';
import { quranIndex } from '../content-policy/quran-corpus';
import { PackLimitsService } from './pack-limits.service';
import {
  ThemeCandidate,
  ThemeSubcategory,
  difficultyFor,
  pickTheme,
  seededRandom,
  themeCandidates,
} from './pack-theme';
import {
  VerifierVerdict,
  applyVerdict,
  contentRuleProblems,
  structuralProblems,
  validateThemePick,
} from './pack-guard';
import {
  THEME_SYSTEM,
  VERIFY_SYSTEM,
  packGenerationInstructions,
  themeUserPrompt,
} from './pack.prompts';
import {
  PACK_GENERATED_ITEMS,
  PACK_MAX_ITEMS,
  PACK_MIN_ITEMS,
  PACK_PROMPT_VERSION,
  PACK_TARGET_ITEMS,
  PACK_THEME_COOLDOWN_DAYS,
  PACK_THEME_DENYLIST,
  PACK_TOKENS,
} from './pack.constants';

export interface PackJob {
  packId: string;
}

export interface PackPick {
  quizId: string;
  source: AiPackItemSource;
}

export interface PackPrep {
  theme: ThemeCandidate;
  candidates: ThemeCandidate[];
  picks: PackPick[];
}

export interface UsageTotals {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
}

type GenerateOutcome =
  { ok: true; quizId: string } | { ok: false; reason: string };

/** Localized title for a rules pack and the push notification. */
export function themeTitle(theme: ThemeCandidate, lang: string): string {
  return lang === 'en' ? theme.nameEn : theme.nameAr;
}

/**
 * Builds packs. `prepare` is pure SQL (used synchronously for rules packs);
 * `run` is the BullMQ worker that adds the model calls. The job never throws for
 * model or validation trouble: every such problem degrades to a catalogue-only
 * pack and is recorded on the row.
 */
@Injectable()
export class PackGeneratorService {
  private readonly logger = new Logger(PackGeneratorService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiService,
    private readonly queues: QueueService,
    private readonly schema: JsonSchemaService,
    private readonly push: PushService,
    private readonly audit: AuditService,
    private readonly limits: PackLimitsService,
  ) {
    this.queues.worker<PackJob>(QUEUES.AI_PACK, (job) => this.run(job), {
      concurrency: 2,
    });
  }

  // ─── Signals and catalogue ────────────────────────────────────────

  /** Arabic locales share one catalogue (`ar`, `ar-EG`, …); other languages match exactly. */
  private langPrefix(lang: string): string {
    return lang.startsWith('ar') ? 'ar%' : lang;
  }

  /** Public quizzes plus verified, unreported quizzes on the AI shelf; never a premium pack. */
  private eligibleSql(aiAuthorId: string): Prisma.Sql {
    return Prisma.sql`NOT q."isPremium" AND (q."status"::text = ANY(${PUBLIC_STATUSES}) OR (q."status" = 'UNLISTED' AND q."authorId" = ${aiAuthorId} AND q."reviewNotes"->>'verdict' = 'pass' AND NOT EXISTS (SELECT 1 FROM "Report" r WHERE r."targetType" = 'QUIZ' AND r."targetId" = q."id" AND r."status" = 'OPEN')))`;
  }

  /** `packId` is the pack being built, which must not count as one of its own recent themes. */
  async candidates(
    userId: string,
    lang: string,
    categoryId: string | undefined,
    seed: string,
    packId?: string,
  ): Promise<ThemeCandidate[]> {
    const aiAuthorId = await this.limits.systemAuthorId();
    const prefix = this.langPrefix(lang);
    const since = new Date(
      Date.now() - PACK_THEME_COOLDOWN_DAYS * 24 * 3600 * 1000,
    );
    const [subs, plays, recent, available] = await Promise.all([
      this.prisma.subcategory.findMany({
        select: {
          id: true,
          categoryId: true,
          slug: true,
          nameAr: true,
          nameEn: true,
          category: { select: { slug: true } },
        },
      }),
      this.prisma.$queryRaw<
        Array<{
          subcategoryId: string;
          plays: number;
          correct: number;
          total: number;
        }>
      >`
        SELECT q."subcategoryId" AS "subcategoryId", COUNT(*)::int AS "plays",
               COALESCE(SUM(p."correct"), 0)::int AS "correct", COALESCE(SUM(p."total"), 0)::int AS "total"
        FROM "QuizPlay" p JOIN "Quiz" q ON q."id" = p."quizId"
        WHERE p."userId" = ${userId} AND p."finished" = true AND p."context"::text <> 'PACK'
          AND q."subcategoryId" IS NOT NULL
        GROUP BY q."subcategoryId"`,
      this.prisma.aiPack.findMany({
        where: {
          userId,
          createdAt: { gte: since },
          subcategoryId: { not: null },
          status: { not: 'FAILED' },
          ...(packId && { id: { not: packId } }),
        },
        select: { subcategoryId: true },
      }),
      this.prisma.$queryRaw<Array<{ id: string; n: number }>>`
        SELECT q."subcategoryId" AS "id", COUNT(*)::int AS "n" FROM "Quiz" q
        WHERE q."subcategoryId" IS NOT NULL AND q."lang" LIKE ${prefix}
          AND q."itemCount" BETWEEN 3 AND 30 AND ${this.eligibleSql(aiAuthorId)}
          AND NOT EXISTS (SELECT 1 FROM "QuizPlay" p WHERE p."quizId" = q."id" AND p."userId" = ${userId})
        GROUP BY q."subcategoryId"`,
    ]);
    const taxonomy: ThemeSubcategory[] = subs.map((s) => ({
      id: s.id,
      categoryId: s.categoryId,
      slug: s.slug,
      categorySlug: s.category.slug,
      nameAr: s.nameAr,
      nameEn: s.nameEn,
    }));
    const h = hijriMonthDay(PackLimitsService.dayKey());
    const signals = {
      plays,
      recentThemes: recent.map((r) => r.subcategoryId as string),
      available: Object.fromEntries(available.map((a) => [a.id, a.n])),
      calendar: { hijriMonth: h?.month ?? null, hijriDay: h?.day ?? null },
      categoryId,
    };
    const list = themeCandidates(taxonomy, signals, seed, PACK_THEME_DENYLIST);
    if (list.length || !categoryId) return list;
    // The requested category has nothing to offer: fall back to the whole catalogue.
    return themeCandidates(
      taxonomy,
      { ...signals, categoryId: undefined },
      seed,
      PACK_THEME_DENYLIST,
    );
  }

  /**
   * Quality-ranked quizzes in the theme the player has not played: the
   * subcategory first, then its category; off-theme quizzes only fill up to the
   * READY minimum.
   */
  async picks(
    userId: string,
    lang: string,
    theme: ThemeCandidate,
    seed: string,
    limit: number,
  ): Promise<PackPick[]> {
    const aiAuthorId = await this.limits.systemAuthorId();
    const prefix = this.langPrefix(lang);
    const rows = await this.prisma.$queryRaw<
      Array<{ id: string; shelf: boolean; tier: number }>
    >`
      SELECT q."id", (q."authorId" = ${aiAuthorId}) AS "shelf",
             CASE WHEN q."subcategoryId" = ${theme.subcategoryId} THEN 0
                  WHEN q."categoryId" = ${theme.categoryId} THEN 1 ELSE 2 END AS "tier"
      FROM "Quiz" q
      WHERE q."lang" LIKE ${prefix} AND q."itemCount" BETWEEN 3 AND 30 AND ${this.eligibleSql(aiAuthorId)}
        AND NOT EXISTS (SELECT 1 FROM "QuizPlay" p WHERE p."quizId" = q."id" AND p."userId" = ${userId})
      ORDER BY "tier",
        CASE q."status" WHEN 'FEATURED' THEN 0 WHEN 'EDITOR_PICK' THEN 1 WHEN 'CURATOR_PICK' THEN 2 WHEN 'LAB' THEN 3 ELSE 4 END,
        CASE WHEN q."ratingCount" > 0 THEN q."ratingSum"::float / q."ratingCount" ELSE 3 END DESC,
        CASE WHEN q."plays" > 0 THEN q."finishes"::float / q."plays" ELSE 0.5 END DESC,
        md5(q."id" || ${seed})
      LIMIT ${limit}`;
    const onTheme = rows.filter((r) => r.tier < 2);
    const filler = rows.filter((r) => r.tier === 2);
    const chosen = [...onTheme];
    while (chosen.length < PACK_MIN_ITEMS && filler.length)
      chosen.push(filler.shift()!);
    return chosen.map((r) => ({
      quizId: r.id,
      source: r.shelf ? 'SHELF' : 'CATALOGUE',
    }));
  }

  async prepare(
    userId: string,
    lang: string,
    categoryId: string | undefined,
    seed: string,
    limit = PACK_TARGET_ITEMS,
    packId?: string,
  ): Promise<PackPrep | null> {
    const candidates = await this.candidates(
      userId,
      lang,
      categoryId,
      seed,
      packId,
    );
    const theme = pickTheme(candidates);
    if (!theme) return null;
    const picks = await this.picks(userId, lang, theme, seed, limit);
    return { theme, candidates, picks };
  }

  // ─── Worker ───────────────────────────────────────────────────────

  async run(job: Job<PackJob>): Promise<void> {
    const pack = await this.prisma.aiPack.findUnique({
      where: { id: job.data.packId },
    });
    if (!pack || pack.status !== 'PENDING') return;
    const usage: UsageTotals = {
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheRead: 0,
      cacheWrite: 0,
    };
    const add = (u: AiUsage) => {
      usage.calls += 1;
      usage.inputTokens += u.inputTokens;
      usage.outputTokens += u.outputTokens;
      usage.cacheRead += u.cacheRead;
      usage.cacheWrite += u.cacheWrite;
    };
    try {
      await this.build(pack, usage, add);
    } catch (err) {
      this.logger.error(
        `pack ${pack.id} failed: ${(err as Error).message}`,
        (err as Error).stack,
      );
      await this.fail(pack, 'internal_error', usage);
    } finally {
      await this.limits.releaseInflight(pack.userId);
    }
  }

  private async build(
    pack: AiPack,
    usage: UsageTotals,
    add: (u: AiUsage) => void,
  ): Promise<void> {
    const prep = await this.prepare(
      pack.userId,
      pack.lang,
      pack.categoryId ?? undefined,
      pack.seed,
      PACK_TARGET_ITEMS,
      pack.id,
    );
    if (!prep) {
      await this.fail(pack, 'no_content', usage);
      return;
    }
    let theme = prep.theme;
    let title = pack.title;
    let description = pack.description;
    let degradedReason: string | null = null;

    if (this.ai.isAvailable() && prep.candidates.length > 1) {
      try {
        const { data, usage: u } = await this.ai.generateJson<unknown>({
          system: THEME_SYSTEM,
          purpose: 'pack_theme',
          userId: pack.userId,
          user: themeUserPrompt({
            lang: pack.lang,
            candidates: prep.candidates.map((c) => ({
              id: c.subcategoryId,
              nameAr: c.nameAr,
              nameEn: c.nameEn,
              categoryEn: c.categorySlug,
              kind: c.kind,
              available: c.available,
            })),
          }),
          tier: 'light',
          maxTokens: PACK_TOKENS.theme,
          temperature: 0.7,
        });
        add(u);
        const pick = validateThemePick(
          data,
          prep.candidates.map((c) => c.subcategoryId),
          quranIndex(),
        );
        if (pick) {
          theme = prep.candidates.find(
            (c) => c.subcategoryId === pick.candidateId,
          )!;
          title = pick.title;
          description = pick.description;
        } else degradedReason = 'theme_pick_invalid';
      } catch (err) {
        degradedReason = 'theme_pick_failed';
        this.logger.warn(`pack ${pack.id} theme: ${(err as Error).message}`);
      }
    }
    const picks =
      theme.subcategoryId === prep.theme.subcategoryId
        ? prep.picks
        : await this.picks(
            pack.userId,
            pack.lang,
            theme,
            pack.seed,
            PACK_TARGET_ITEMS,
          );

    let generated = pack.generatedQuizId;
    if (!generated && picks.length < PACK_TARGET_ITEMS) {
      const result = await this.generate(pack, theme, title, add);
      if (result.ok) generated = result.quizId;
      else degradedReason = degradedReason ?? result.reason;
    }

    const items: PackPick[] = [
      ...(generated
        ? [{ quizId: generated, source: 'GENERATED' as AiPackItemSource }]
        : []),
      ...picks.filter((p) => p.quizId !== generated),
    ].slice(0, PACK_MAX_ITEMS);
    if (items.length < PACK_MIN_ITEMS) {
      await this.fail(pack, 'not_enough_content', usage);
      return;
    }
    await this.prisma.$transaction([
      this.prisma.aiPackItem.createMany({
        data: items.map((it, i) => ({
          packId: pack.id,
          quizId: it.quizId,
          order: i,
          source: it.source,
        })),
        skipDuplicates: true,
      }),
      this.prisma.aiPack.update({
        where: { id: pack.id },
        data: {
          status: 'READY',
          title,
          description,
          categoryId: theme.categoryId,
          subcategoryId: theme.subcategoryId,
          degradedReason,
          usage: usage as unknown as Prisma.InputJsonValue,
        },
      }),
    ]);
    await this.audit.log({
      userId: pack.userId,
      action: 'ai.pack_generated',
      resource: 'ai_pack',
      resourceId: pack.id,
      metadata: {
        theme: theme.slug,
        items: items.length,
        generated: !!generated,
        degradedReason,
        usage,
      },
    });
    await this.notify(pack.userId, pack.id, 'READY', title);
    this.logger.log(
      `pack ${pack.id}: ${theme.slug}, ${items.length} items, generated=${!!generated}, ${usage.calls} calls`,
    );
  }

  private async fail(
    pack: AiPack,
    reason: string,
    usage: UsageTotals,
  ): Promise<void> {
    await this.prisma.aiPack.update({
      where: { id: pack.id },
      data: {
        status: 'FAILED',
        failReason: reason,
        usage: usage as unknown as Prisma.InputJsonValue,
      },
    });
    if (pack.generator === 'AI')
      await this.limits.refundUserQuota(pack.userId, pack.createdAt);
    await this.audit.log({
      userId: pack.userId,
      action: 'ai.pack_failed',
      resource: 'ai_pack',
      resourceId: pack.id,
      metadata: { reason, usage },
    });
    await this.notify(pack.userId, pack.id, 'FAILED', pack.title);
  }

  private async notify(
    userId: string,
    packId: string,
    status: 'READY' | 'FAILED',
    title: string,
  ): Promise<void> {
    try {
      await this.push.send(userId, {
        kind: status === 'READY' ? 'pack_ready' : 'pack_failed',
        vars: { title },
        data: { packId, status },
      });
    } catch (err) {
      this.logger.warn(`pack ${packId} notify: ${(err as Error).message}`);
    }
  }

  // ─── Generation ───────────────────────────────────────────────────

  private schemaErrors(doc: QuizDocument, format: QuizFormat): string[] {
    const errors = this.schema.validate('quiz-document', doc);
    if (doc.format !== format) errors.push('format mismatch');
    return errors;
  }

  /**
   * One text-only quiz for the theme. Every check is blocking and the global
   * budget slot is given back whenever nothing is persisted.
   */
  private async generate(
    pack: AiPack,
    theme: ThemeCandidate,
    title: string,
    add: (u: AiUsage) => void,
  ): Promise<GenerateOutcome> {
    if (!this.ai.isAvailable()) return { ok: false, reason: 'ai_unavailable' };
    if (!(await this.limits.reserveGlobal()))
      return { ok: false, reason: 'global_cap' };
    const giveBack = async (reason: string): Promise<GenerateOutcome> => {
      await this.limits.releaseGlobal();
      return { ok: false, reason };
    };
    const format: QuizFormat =
      seededRandom(`${pack.seed}:format`)() < 0.6
        ? 'MULTIPLE_CHOICE'
        : 'CLASSIC';
    const difficulty = pack.difficulty ?? difficultyFor(theme.accuracy);
    const inputKinds = format === 'CLASSIC' ? ['typed', 'mcq'] : ['mcq'];

    let doc: QuizDocument | null = null;
    let lastProblem = '';
    for (let attempt = 0; attempt < 2 && !doc; attempt++) {
      let data: QuizDocument;
      try {
        const r = await this.ai.generateJson<QuizDocument>({
          system: DRAFT_SYSTEM,
          purpose: 'pack_generate',
          userId: pack.userId,
          user: draftUserPrompt({
            format,
            topic: `${theme.nameEn} (${theme.nameAr})`,
            count: PACK_GENERATED_ITEMS,
            lang: pack.lang,
            difficulty,
            inputKinds,
            instructions: packGenerationInstructions(theme.nameEn, lastProblem),
          }),
          tier: 'standard',
          maxTokens: PACK_TOKENS.generate,
          temperature: 0.7,
        });
        add(r.usage);
        data = r.data;
      } catch (err) {
        lastProblem = `generation_failed: ${(err as Error).message}`;
        break;
      }
      const { doc: coerced, errors } = coerceDraft(data, format, (d, f) =>
        this.schemaErrors(d, f),
      );
      const problems = errors.length
        ? errors
        : [
            ...validateDocumentSemantics(coerced),
            ...structuralProblems(coerced),
            ...contentRuleProblems({ doc: coerced, title }, quranIndex()),
          ];
      if (problems.length) {
        lastProblem = `invalid: ${problems[0]}`;
        continue;
      }
      doc = coerced;
    }
    if (!doc) return giveBack(lastProblem || 'invalid');

    const hash = contentHash(doc);
    const duplicate = await this.prisma.quiz.findFirst({
      where: { contentHash: hash, status: { not: 'REMOVED' } },
      select: { id: true },
    });
    if (duplicate) return giveBack('duplicate');

    let verdict: VerifierVerdict;
    try {
      const r = await this.ai.generateJson<VerifierVerdict>({
        system: VERIFY_SYSTEM,
        purpose: 'pack_verify',
        userId: pack.userId,
        user: `Title: ${title}\nLocale: ${pack.lang}\nDocument:\n${JSON.stringify(doc)}`,
        tier: 'standard',
        maxTokens: PACK_TOKENS.verify,
        temperature: 0,
      });
      add(r.usage);
      verdict = r.data;
    } catch (err) {
      return giveBack(`verifier_failed: ${(err as Error).message}`);
    }
    const outcome = applyVerdict(doc, verdict);
    if (!outcome.ok) return giveBack(`rejected: ${outcome.reason}`);
    const finalDoc = outcome.doc;

    const aiAuthorId = await this.limits.systemAuthorId();
    const now = new Date();
    const quizId = randomUUID();
    const json = finalDoc as unknown as Prisma.InputJsonValue;
    await this.prisma.$transaction([
      this.prisma.quiz.create({
        data: {
          id: quizId,
          authorId: aiAuthorId,
          title,
          description: null,
          lang: pack.lang,
          format,
          categoryId: theme.categoryId,
          subcategoryId: theme.subcategoryId,
          tags: ['ai-pack'],
          difficulty,
          status: 'UNLISTED',
          isAiGenerated: true,
          publishedVersion: 1,
          draftVersion: 2,
          itemCount: finalDoc.items.length,
          estimatedSeconds: estimateSeconds(finalDoc),
          contentHash: hash,
          publishedAt: now,
          reviewNotes: {
            verdict: 'pass',
            promptVersion: PACK_PROMPT_VERSION,
            packId: pack.id,
            dropped: outcome.dropped,
            verifier: verdict,
          } as unknown as Prisma.InputJsonValue,
          versions: {
            create: [
              {
                version: 1,
                doc: json,
                answerKeys: computeAnswerKeys(
                  finalDoc,
                ) as unknown as Prisma.InputJsonValue,
                itemCount: finalDoc.items.length,
                publishedAt: now,
              },
              { version: 2, doc: json, itemCount: finalDoc.items.length },
            ],
          },
        },
      }),
      this.prisma.aiPack.update({
        where: { id: pack.id },
        data: { generatedQuizId: quizId },
      }),
    ]);
    return { ok: true, quizId };
  }
}
