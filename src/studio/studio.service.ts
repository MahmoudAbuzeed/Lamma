import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, QuizFormat } from '@prisma/client';
import { createHash } from 'crypto';
import { Job } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import { AiService } from '../ai/ai.service';
import { dedupeAliases, ruleAliases } from './aliases';
import { gridSlots } from './grid';
import { TtsService } from '../tts/tts.service';
import { SttService } from '../tts/stt.service';
import { MediaService } from '../media/media.service';
import { QueueService } from '../queue/queue.service';
import { QUEUES } from '../queue/queue.constants';
import { QuizService } from '../quiz/quiz.service';
import { EntitlementService } from '../subscription/entitlement.service';
import {
  QuizDocument,
  FORMAT_INPUTS,
  validateDocumentSemantics,
} from '../quiz/quiz-document';
import { normalize } from '../answer-match/normalize';
import { VOICES } from '../tts/voices';
import { parseCsv, parsePaste, ParsedItem } from './import-parser';
import {
  DRAFT_SYSTEM,
  PRE_REVIEW_SYSTEM,
  draftUserPrompt,
} from './ai-draft.prompts';
import {
  AiDraftDto,
  ParseTextDto,
  PhotoImportDto,
  TtsPromptDto,
  VoiceImportDto,
  AliasesDto,
  GridCluesDto,
  GridSlotsDto,
  ImageSuggestDto,
} from './dto/studio.dto';

const ALIASES_SYSTEM = `You propose extra accepted spellings for trivia answers. For each item return aliases a player might reasonably type that are NOT covered by simple normalization (hamza, taa marbuta, diacritics, digits and the article "ال" are already folded). Useful aliases: transliterations between Arabic and Latin script, widely used alternative names or nicknames, dialect spellings (Egyptian, Gulf), common misspellings that stay unambiguous, abbreviations. Never add a different entity, a partial answer that could mean several things, or a translation that changes the meaning. Reply with JSON only: {"items":[{"id":"...","aliases":["..."]}]} with at most 8 aliases per item.`;

const CLUES_SYSTEM = `You write crossword clues for a trivia app. For each word return one concise clue in the requested language (Egyptian Arabic for ar-EG, Gulf Arabic for ar-SA, English for en), at most 90 characters, that does not contain the answer or an obvious part of it. Keep clues fair and family-friendly, in the style of a newspaper crossword; use the theme when given. Reply with JSON only: {"clues":[{"id":"...","clue":"..."}]}.`;

const IMAGE_SUGGEST_SYSTEM = `You help a trivia creator turn an image into a quiz item. Identify what the image shows as specifically as you can (film or series title, person, place, logo, team, dish, landmark). Reply with JSON only: {"subject":"what it shows","answer":"the expected answer in the requested language","aliases":["other accepted spellings, names or transliterations"],"tags":["3-6 short tags"],"prompt":"a one-line question to ask about this image, in the requested language","decoys":["3 plausible wrong options of the same kind"],"confidence":0.0-1.0,"notes":"anything the creator should check, such as rights or ambiguity"}. If you cannot identify it, say so in notes and keep confidence low.`;

const AI_DRAFT_DAILY_LIMIT: Record<number, number> = {
  0: 3,
  1: 10,
  2: 30,
  3: 1000,
};

const PHOTO_SYSTEM = `You extract quiz material from a photo of a printed or handwritten list (Arabic or English). Reply with JSON only: {"items":[{"prompt":"...","answer":"...","aliases":[],"hint":"..."}]}. If a line is a single term without a question, put it in "answer" and leave "prompt" empty. Keep the original language and spelling.`;

export interface PreReviewJob {
  quizId: string;
  version: number;
}

/** Stable fingerprint of a document's content for duplicate detection. */
export function contentHash(doc: QuizDocument): string {
  const parts = doc.items
    .map(
      (i) =>
        `${normalize(i.prompt.text ?? '')}|${normalize(i.answer?.canonical ?? i.input.correctOptionId ?? '')}`,
    )
    .sort();
  return createHash('sha256')
    .update(`${doc.format}:${parts.join('\n')}`)
    .digest('hex');
}

@Injectable()
export class StudioService {
  private readonly logger = new Logger(StudioService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly flags: FeatureFlagService,
    private readonly ai: AiService,
    private readonly tts: TtsService,
    private readonly stt: SttService,
    private readonly media: MediaService,
    private readonly queues: QueueService,
    private readonly quizzes: QuizService,
    private readonly entitlements: EntitlementService,
  ) {
    this.queues.worker<PreReviewJob>(
      QUEUES.PRE_REVIEW,
      (job) => this.runPreReview(job),
      { concurrency: 2 },
    );
  }

  // ─── Creator helpers ──────────────────────────────────────────────

  /** Rule-based spelling variants first, then an AI pass for transliterations and alternate names. */
  async aliases(dto: AliasesDto) {
    const lang = dto.lang ?? 'ar-EG';
    const byId = dto.items.map((it, i) => ({
      id: it.id ?? `item-${i + 1}`,
      canonical: it.canonical.trim(),
      aliases: it.aliases ?? [],
    }));
    const aiAliases = new Map<string, string[]>();
    const useAi = dto.useAi !== false && this.ai.isAvailable();
    if (useAi) {
      try {
        const { data } = await this.ai.generateJson<{
          items: Array<{ id: string; aliases: string[] }>;
        }>({
          system: ALIASES_SYSTEM,
          user: JSON.stringify({
            lang,
            items: byId.map((it) => ({
              id: it.id,
              canonical: it.canonical,
              existing: it.aliases,
            })),
          }),
          tier: 'light',
          maxTokens: 2500,
          temperature: 0.2,
        });
        for (const it of data.items ?? [])
          if (Array.isArray(it.aliases))
            aiAliases.set(it.id, it.aliases.map(String));
      } catch (err) {
        this.logger.warn(`alias AI pass skipped: ${(err as Error).message}`);
      }
    }
    return {
      ai: useAi,
      items: byId.map((it) => ({
        id: it.id,
        canonical: it.canonical,
        suggestions: dedupeAliases(it.canonical, it.aliases, [
          ...ruleAliases(it.canonical).map((text) => ({
            text,
            source: 'rule' as const,
          })),
          ...(aiAliases.get(it.id) ?? []).map((text) => ({
            text,
            source: 'ai' as const,
          })),
        ]),
      })),
    };
  }

  /** Crossword numbering and runs for the grid editor; no I/O. */
  gridSlots(dto: GridSlotsDto) {
    return gridSlots(dto.rows, dto.cols, dto.cells);
  }

  /** AI clues for grid answers; 503 when the AI is off. */
  async gridClues(dto: GridCluesDto) {
    const { data, usage } = await this.ai.generateJson<{
      clues: Array<{ id: string; clue: string }>;
    }>({
      system: CLUES_SYSTEM,
      user: JSON.stringify({
        lang: dto.lang ?? 'ar-EG',
        theme: dto.theme ?? null,
        words: dto.words,
      }),
      tier: 'light',
      maxTokens: 3000,
      temperature: 0.6,
    });
    const known = new Set(dto.words.map((w) => w.id));
    return {
      clues: (data.clues ?? [])
        .filter((c) => known.has(c.id) && typeof c.clue === 'string')
        .map((c) => ({ id: c.id, clue: c.clue.trim().slice(0, 200) })),
      usage,
    };
  }

  /** Looks at an uploaded image and proposes the item: answer, aliases, tags, decoys. */
  async suggestFromImage(
    userId: string,
    mediaId: string,
    dto: ImageSuggestDto,
  ) {
    const image = await this.media.imageForVision(userId, mediaId);
    const { data, usage } = await this.ai.generateJson<{
      subject: string;
      answer: string;
      aliases: string[];
      tags: string[];
      prompt: string;
      decoys: string[];
      confidence: number;
      notes?: string;
    }>({
      system: IMAGE_SUGGEST_SYSTEM,
      user: JSON.stringify({
        lang: dto.lang ?? 'ar-EG',
        context: dto.context ?? null,
      }),
      tier: 'standard',
      maxTokens: 800,
      temperature: 0.2,
      images: [image],
    });
    return {
      subject: data.subject ?? '',
      answer: data.answer ?? '',
      aliases: Array.isArray(data.aliases) ? data.aliases.slice(0, 10) : [],
      tags: Array.isArray(data.tags) ? data.tags.slice(0, 8) : [],
      prompt: data.prompt ?? '',
      decoys: Array.isArray(data.decoys) ? data.decoys.slice(0, 5) : [],
      confidence: Math.max(0, Math.min(1, Number(data.confidence) || 0)),
      notes: data.notes ?? null,
      usage,
    };
  }

  // ─── Imports ──────────────────────────────────────────────────────

  parseText(dto: ParseTextDto): {
    items: ParsedItem[];
    suggestedFormat: QuizFormat;
  } {
    const items =
      dto.kind === 'csv' ||
      (!dto.kind &&
        dto.text.includes(',') &&
        /\n/.test(dto.text) &&
        /^[^\n]*,[^\n]*\n/.test(dto.text) &&
        /question|prompt|answer|السؤال|الإجابة/i.test(dto.text.split('\n')[0]))
        ? parseCsv(dto.text)
        : parsePaste(dto.text);
    const suggestedFormat: QuizFormat =
      items.length && items.every((i) => i.options && i.options.length >= 2)
        ? 'MULTIPLE_CHOICE'
        : 'CLASSIC';
    return { items, suggestedFormat };
  }

  async importPhoto(dto: PhotoImportDto): Promise<{ items: ParsedItem[] }> {
    const { data } = await this.ai.generateJson<{ items: ParsedItem[] }>({
      system: PHOTO_SYSTEM,
      user: `Language hint: ${dto.lang ?? 'ar-EG'}. Extract the list.`,
      tier: 'standard',
      maxTokens: 4000,
      images: [{ base64: dto.imageBase64, mediaType: dto.mime }],
      temperature: 0,
    });
    return {
      items: (data.items ?? []).map((i) => ({
        prompt: i.prompt ?? '',
        answer: i.answer ?? '',
        aliases: i.aliases ?? [],
        hint: i.hint,
      })),
    };
  }

  async importVoice(
    dto: VoiceImportDto,
  ): Promise<{ items: ParsedItem[]; transcript: string }> {
    const candidates = await this.stt.recognize(
      Buffer.from(dto.audioBase64, 'base64'),
      dto.mime,
      dto.lang ?? 'ar-EG',
    );
    const transcript = candidates[0]?.text ?? '';
    // Spoken lists use "then" / "و" / pauses; split on those and parse each chunk.
    const lines = transcript
      .split(/\s*(?:،|,|\.|؛|;|\bthen\b|\bوبعدين\b|\bثم\b)\s*/i)
      .filter(Boolean)
      .join('\n');
    return { items: parsePaste(lines), transcript };
  }

  /** Turns parsed items into a document of the requested format (CLASSIC or MULTIPLE_CHOICE). */
  itemsToDocument(items: ParsedItem[], format: QuizFormat): QuizDocument {
    if (format === 'MULTIPLE_CHOICE') {
      return {
        version: 1,
        format,
        settings: { defaultInput: 'mcq', allowedInputs: ['mcq'] },
        items: items
          .filter((i) => i.options && i.options.length >= 2)
          .map((i, n) => ({
            id: `i${n + 1}`,
            prompt: { kind: 'text', text: i.prompt || i.answer },
            input: {
              kind: 'mcq',
              options: i.options!.map((t, k) => ({
                id: `i${n + 1}o${k + 1}`,
                text: t,
              })),
              correctOptionId: `i${n + 1}o${(i.correctIndex ?? 0) + 1}`,
            },
            ...(i.hint && { hint: i.hint }),
          })),
      };
    }
    const hasPrompts = items.some((i) => i.prompt);
    return {
      version: 1,
      format: 'CLASSIC',
      settings: {
        defaultInput: 'typed',
        allowedInputs: ['typed', 'handwriting', 'voice'],
        timeLimitSec: Math.max(60, items.length * 12),
      },
      ...(items.some((i) => i.hint) && {
        columns: [{ key: 'hint', label: 'Hint' }],
      }),
      items: items.map((i, n) => ({
        id: `i${n + 1}`,
        prompt: {
          kind: 'text',
          text: hasPrompts ? i.prompt || `${n + 1}` : `${n + 1}`,
        },
        input: { kind: 'typed' },
        answer: { canonical: i.answer, aliases: i.aliases },
        ...(i.hint && { columns: { hint: i.hint } }),
      })),
    };
  }

  // ─── AI drafting ──────────────────────────────────────────────────

  async aiDraft(userId: string, quizId: string, dto: AiDraftDto) {
    if (!this.flags.isEnabled('ai_drafts'))
      throw new ForbiddenException({
        message: 'AI drafting is unavailable',
        code: 'AI_DRAFTS_OFF',
      });
    const quiz = await this.prisma.quiz.findUnique({
      where: { id: quizId },
      select: {
        id: true,
        authorId: true,
        format: true,
        lang: true,
        difficulty: true,
        draftVersion: true,
        title: true,
      },
    });
    if (!quiz) throw new NotFoundException('Quiz not found');
    if (quiz.authorId !== userId) throw new ForbiddenException('Not your quiz');
    await this.consumeDraftQuota(userId);

    const allowed = FORMAT_INPUTS[quiz.format];
    const inputKinds = (dto.inputKinds ?? [allowed[0]]).filter((k) =>
      allowed.includes(k as never),
    );
    const { data, usage } = await this.ai.generateJson<QuizDocument>({
      system: DRAFT_SYSTEM,
      user: draftUserPrompt({
        format: quiz.format,
        topic: dto.topic,
        count: dto.count ?? 10,
        lang: dto.lang ?? quiz.lang,
        difficulty: dto.difficulty ?? quiz.difficulty,
        inputKinds: inputKinds.length ? inputKinds : [allowed[0]],
        instructions: dto.instructions,
      }),
      tier: 'standard',
      maxTokens: 8000,
      temperature: 0.7,
    });
    const doc = this.coerceDraft(data, quiz.format);
    const problems = validateDocumentSemantics(doc);
    await this.prisma.$transaction([
      this.prisma.quizVersion.upsert({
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
      }),
      this.prisma.quiz.update({
        where: { id: quizId },
        data: {
          isAiGenerated: true,
          ...(quiz.title === 'Untitled' && { title: dto.topic }),
        },
      }),
    ]);
    this.logger.log(
      `ai draft ${quizId}: ${doc.items.length} items, ${usage.inputTokens}/${usage.outputTokens} tokens`,
    );
    return { doc, problems, usage };
  }

  private coerceDraft(data: QuizDocument, format: QuizFormat): QuizDocument {
    const doc = { ...data, version: 1 as const, format };
    const allowed = FORMAT_INPUTS[format];
    doc.settings = {
      ...(doc.settings ?? {}),
      defaultInput: allowed.includes(doc.settings?.defaultInput)
        ? doc.settings.defaultInput
        : allowed[0],
      allowedInputs: (doc.settings?.allowedInputs ?? [allowed[0]]).filter((k) =>
        allowed.includes(k),
      ),
    };
    if (!doc.settings.allowedInputs.length)
      doc.settings.allowedInputs = [allowed[0]];
    doc.items = (doc.items ?? []).map((item, i) => ({
      ...item,
      id: item.id || `i${i + 1}`,
    }));
    for (const item of doc.items) {
      if (!doc.settings.allowedInputs.includes(item.input?.kind))
        doc.settings.allowedInputs.push(item.input?.kind);
    }
    doc.settings.allowedInputs = doc.settings.allowedInputs.filter((k) =>
      allowed.includes(k),
    );
    const schemaErrors = this.quizzes.validateDocumentSchemaOnly(doc, format);
    if (schemaErrors.length) {
      throw new BadRequestException({
        message: 'The AI draft did not match the document schema; try again',
        code: 'AI_DRAFT_INVALID',
        errors: schemaErrors.slice(0, 10),
      });
    }
    return doc;
  }

  private async consumeDraftQuota(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { trustLevel: true, isAdmin: true, isGuest: true },
    });
    if (!user || user.isGuest)
      throw new ForbiddenException({
        message: 'Sign in to use AI drafts',
        code: 'GUEST_RESTRICTED',
      });
    if (user.isAdmin) return;
    const plan = await this.entitlements.limitsFor(userId);
    const limit = plan.capabilities.unlimitedAiDrafts
      ? 1_000_000
      : Math.max(
          AI_DRAFT_DAILY_LIMIT[Math.min(user.trustLevel, 3)] ?? 3,
          plan.aiDraftsPerDay,
        );
    const day = new Date().toISOString().slice(0, 10);
    const key = `quota:ai-draft:${userId}:${day}`;
    const used = await this.redis.client.incr(key);
    if (used === 1) await this.redis.client.expire(key, 36 * 3600);
    if (used > limit) {
      await this.redis.client.decr(key);
      throw new ForbiddenException({
        message: `AI drafts: ${limit} per day at your current level`,
        code: 'AI_DRAFT_QUOTA',
      });
    }
  }

  // ─── Host-voiced prompts ──────────────────────────────────────────

  voices() {
    return VOICES;
  }

  async renderTts(userId: string, dto: TtsPromptDto) {
    const buf = await this.tts.synthesize(
      dto.text,
      dto.lang ?? 'ar-EG',
      dto.voice,
      dto.style,
    );
    const asset = await this.media.createFromBuffer(
      userId,
      'AUDIO',
      buf,
      'audio/mpeg',
      { attribution: 'tts' },
    );
    const urls = await this.media.urlsFor(asset);
    return {
      assetId: asset.id,
      mime: 'audio/mpeg',
      bytes: buf.length,
      url: urls.original,
      mediaRef: {
        id: `tts-${asset.id.slice(0, 8)}`,
        assetId: asset.id,
        kind: 'audio',
      },
    };
  }

  // ─── AI pre-review (publish pipeline) ─────────────────────────────

  async runPreReview(job: Job<PreReviewJob>): Promise<void> {
    const { quizId, version } = job.data;
    const row = await this.prisma.quizVersion.findUnique({
      where: { quizId_version: { quizId, version } },
      select: {
        doc: true,
        quiz: {
          select: { status: true, title: true, lang: true, authorId: true },
        },
      },
    });
    if (!row || row.quiz.status !== 'REVIEW') return;
    const doc = row.doc as unknown as QuizDocument;
    const hash = contentHash(doc);
    const duplicate = await this.prisma.quiz.findFirst({
      where: {
        contentHash: hash,
        id: { not: quizId },
        status: { in: ['LAB', 'CURATOR_PICK', 'EDITOR_PICK', 'FEATURED'] },
      },
      select: { id: true, title: true },
    });
    const notes: Record<string, unknown> = {
      reviewedAt: new Date().toISOString(),
      contentHash: hash,
    };
    let verdict: 'pass' | 'flag' = 'pass';
    if (duplicate) {
      verdict = 'flag';
      notes.duplicateOf = duplicate;
    }
    try {
      const { data } = await this.ai.generateJson<{
        verdict: 'pass' | 'flag';
        issues: unknown[];
        suggestedTags?: string[];
        suggestedDifficulty?: string;
        summary?: string;
      }>({
        system: PRE_REVIEW_SYSTEM,
        user: `Title: ${row.quiz.title}\nLocale: ${row.quiz.lang}\nDocument:\n${JSON.stringify(doc).slice(0, 60_000)}`,
        tier: 'standard',
        maxTokens: 2000,
        temperature: 0,
      });
      notes.ai = data;
      if (data.verdict === 'flag') verdict = 'flag';
    } catch (err) {
      // AI trouble never blocks a creator: publish and leave a note.
      notes.aiError = (err as Error).message;
    }
    await this.prisma.quiz.update({
      where: { id: quizId },
      data: {
        contentHash: hash,
        reviewNotes: notes as Prisma.InputJsonValue,
        status: verdict === 'pass' ? 'LAB' : 'REVIEW',
      },
    });
    this.logger.log(`pre-review ${quizId} v${version}: ${verdict}`);
  }
}
