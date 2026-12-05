import { Test } from '@nestjs/testing';
import type { Job } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { AiService } from '../ai/ai.service';
import { QueueService } from '../queue/queue.service';
import { JsonSchemaService } from '../common/schema/json-schema.service';
import { PushService } from '../push/push.service';
import { AuditService } from '../audit/audit.service';
import { PackLimitsService } from './pack-limits.service';
import { PackGeneratorService, PackJob } from './pack-generator.service';

const AI_AUTHOR = 'user-lamma-ai';
const SUBS = [
  {
    id: 's1',
    categoryId: 'c1',
    slug: 'egyptian-league',
    nameAr: 'الدوري',
    nameEn: 'Egyptian League',
    category: { slug: 'sports' },
  },
  {
    id: 's2',
    categoryId: 'c2',
    slug: 'capitals',
    nameAr: 'عواصم',
    nameEn: 'Capitals',
    category: { slug: 'geography' },
  },
  {
    id: 's3',
    categoryId: 'c3',
    slug: 'space',
    nameAr: 'فضاء',
    nameEn: 'Space',
    category: { slug: 'science' },
  },
];
const usage = {
  model: 'm',
  inputTokens: 10,
  outputTokens: 5,
  cacheRead: 0,
  cacheWrite: 0,
};

function generatedDoc() {
  return {
    version: 1,
    format: 'MULTIPLE_CHOICE',
    settings: { defaultInput: 'mcq', allowedInputs: ['mcq'] },
    items: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({
      id: `i${n}`,
      prompt: { kind: 'text', text: `سؤال ${n}؟` },
      input: {
        kind: 'mcq',
        options: [1, 2, 3, 4].map((o) => ({
          id: `i${n}o${o}`,
          text: `خيار ${n}${o}`,
        })),
        correctOptionId: `i${n}o1`,
      },
      explanation: `شرح ${n}`,
    })),
  };
}

function basePack(over: Record<string, unknown> = {}) {
  return {
    id: 'pack-1',
    userId: 'u1',
    lang: 'ar-EG',
    status: 'PENDING',
    generator: 'AI',
    title: 'الدوري',
    description: null,
    categoryId: null,
    subcategoryId: null,
    seed: 'seed',
    promptVersion: 1,
    generatedQuizId: null,
    degradedReason: null,
    failReason: null,
    usage: null,
    reaction: null,
    expiresAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  };
}

interface Harness {
  service: PackGeneratorService;
  prisma: Record<string, any>;
  ai: { isAvailable: jest.Mock; generateJson: jest.Mock };
  limits: Record<string, jest.Mock>;
  push: { send: jest.Mock };
  audit: { log: jest.Mock };
}

async function harness(opts: {
  pack?: Record<string, unknown>;
  picks?: Array<{ id: string; shelf: boolean; tier: number }>;
  schemaErrors?: string[];
  aiAvailable?: boolean;
  reserveGlobal?: boolean;
}): Promise<Harness> {
  const picks = opts.picks ?? [
    { id: 'q1', shelf: false, tier: 0 },
    { id: 'q2', shelf: true, tier: 0 },
  ];
  const prisma: Record<string, any> = {
    aiPack: {
      findUnique: jest.fn().mockResolvedValue(basePack(opts.pack)),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
    },
    aiPackItem: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
    subcategory: { findMany: jest.fn().mockResolvedValue(SUBS) },
    quiz: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'generated' }),
    },
    $queryRaw: jest.fn((strings: TemplateStringsArray) => {
      const sql = strings.join('?');
      if (sql.includes('AS "tier"')) return Promise.resolve(picks);
      if (sql.includes('AS "n"'))
        return Promise.resolve(SUBS.map((s) => ({ id: s.id, n: 4 })));
      return Promise.resolve([
        { subcategoryId: 's1', plays: 5, correct: 30, total: 50 },
      ]);
    }),
    $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
  };
  const ai = {
    isAvailable: jest.fn().mockReturnValue(opts.aiAvailable ?? true),
    generateJson: jest.fn(),
  };
  const limits: Record<string, jest.Mock> = {
    systemAuthorId: jest.fn().mockResolvedValue(AI_AUTHOR),
    reserveGlobal: jest.fn().mockResolvedValue(opts.reserveGlobal ?? true),
    releaseGlobal: jest.fn().mockResolvedValue(undefined),
    refundUserQuota: jest.fn().mockResolvedValue(undefined),
    releaseInflight: jest.fn().mockResolvedValue(undefined),
  };
  const push = { send: jest.fn().mockResolvedValue('socket') };
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const module = await Test.createTestingModule({
    providers: [
      PackGeneratorService,
      { provide: PrismaService, useValue: prisma },
      { provide: AiService, useValue: ai },
      { provide: QueueService, useValue: { worker: jest.fn() } },
      {
        provide: JsonSchemaService,
        useValue: { validate: jest.fn(() => [...(opts.schemaErrors ?? [])]) },
      },
      { provide: PushService, useValue: push },
      { provide: AuditService, useValue: audit },
      { provide: PackLimitsService, useValue: limits },
    ],
  }).compile();
  return {
    service: module.get(PackGeneratorService),
    prisma,
    ai,
    limits,
    push,
    audit,
  };
}

const job = { data: { packId: 'pack-1' } } as Job<PackJob>;
const themePick = {
  candidateId: 's1',
  title: 'ليلة الدوري',
  description: 'كورة',
};
const readyUpdate = (h: Harness) =>
  h.prisma.aiPack.update.mock.calls
    .map((c: any[]) => c[0].data)
    .find((d: any) => d.status === 'READY');

describe('PackGeneratorService.run', () => {
  it('builds a catalogue-only pack when the AI is off and releases the lock', async () => {
    const h = await harness({ aiAvailable: false });
    await h.service.run(job);
    expect(h.ai.generateJson).not.toHaveBeenCalled();
    expect(h.prisma.quiz.create).not.toHaveBeenCalled();
    const data = readyUpdate(h);
    expect(data.degradedReason).toBe('ai_unavailable');
    const items = h.prisma.aiPackItem.createMany.mock.calls[0][0].data;
    expect(items.map((i: any) => i.source)).toEqual(['CATALOGUE', 'SHELF']);
    expect(h.limits.releaseInflight).toHaveBeenCalledWith('u1');
    expect(h.push.send).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({
        kind: 'pack_ready',
        data: { packId: 'pack-1', status: 'READY' },
      }),
    );
  });

  it('persists a verified quiz UNLISTED under the AI author, first in the pack', async () => {
    const h = await harness({});
    h.ai.generateJson
      .mockResolvedValueOnce({ data: themePick, usage })
      .mockResolvedValueOnce({ data: generatedDoc(), usage })
      .mockResolvedValueOnce({ data: { verdict: 'pass', issues: [] }, usage });
    await h.service.run(job);
    expect(h.ai.generateJson).toHaveBeenCalledTimes(3);
    const quiz = h.prisma.quiz.create.mock.calls[0][0].data;
    expect(quiz.authorId).toBe(AI_AUTHOR);
    expect(quiz.status).toBe('UNLISTED');
    expect(quiz.isAiGenerated).toBe(true);
    expect(quiz.title).toBe('ليلة الدوري');
    expect(quiz.tags).toEqual(['ai-pack']);
    expect(quiz.versions.create[0].answerKeys.items).toBeDefined();
    expect(quiz.reviewNotes.verdict).toBe('pass');
    const data = readyUpdate(h);
    expect(data.title).toBe('ليلة الدوري');
    expect(data.degradedReason).toBeNull();
    expect(data.usage.calls).toBe(3);
    const items = h.prisma.aiPackItem.createMany.mock.calls[0][0].data;
    expect(items[0]).toMatchObject({
      quizId: quiz.id,
      source: 'GENERATED',
      order: 0,
    });
    expect(items).toHaveLength(3);
    expect(h.limits.releaseGlobal).not.toHaveBeenCalled();
  });

  it('drops the quiz and gives the budget slot back when the verifier finds a factual issue', async () => {
    const h = await harness({});
    h.ai.generateJson
      .mockResolvedValueOnce({ data: themePick, usage })
      .mockResolvedValueOnce({ data: generatedDoc(), usage })
      .mockResolvedValueOnce({
        data: {
          verdict: 'pass',
          issues: [{ itemId: 'i2', kind: 'factual', note: 'wrong year' }],
        },
        usage,
      });
    await h.service.run(job);
    expect(h.prisma.quiz.create).not.toHaveBeenCalled();
    expect(h.limits.releaseGlobal).toHaveBeenCalledTimes(1);
    expect(readyUpdate(h).degradedReason).toMatch(/^rejected: factual/);
  });

  it('retries a structurally invalid draft once, then degrades', async () => {
    const h = await harness({
      schemaErrors: ['items must have at least 1 item'],
    });
    h.ai.generateJson
      .mockResolvedValueOnce({ data: themePick, usage })
      .mockResolvedValue({ data: generatedDoc(), usage });
    await h.service.run(job);
    expect(h.ai.generateJson).toHaveBeenCalledTimes(3);
    expect(h.prisma.quiz.create).not.toHaveBeenCalled();
    expect(readyUpdate(h).degradedReason).toMatch(/^invalid:/);
    expect(h.limits.releaseGlobal).toHaveBeenCalledTimes(1);
  });

  it('throws away a quiz that breaks a content rule, says why on the retry, then degrades', async () => {
    const h = await harness({});
    const cathedral = generatedDoc();
    cathedral.items[2].explanation = 'كاتدرائية نوتردام في باريس.';
    const quote = generatedDoc();
    quote.items[5].prompt.text =
      'في أي سورة جاء قوله تعالى: «إنا أعطيناك الكوثر»؟';
    h.ai.generateJson
      .mockResolvedValueOnce({ data: themePick, usage })
      .mockResolvedValueOnce({ data: cathedral, usage })
      .mockResolvedValueOnce({ data: quote, usage });
    await h.service.run(job);
    expect(h.ai.generateJson).toHaveBeenCalledTimes(3);
    const [first, second] = [1, 2].map(
      (n) => h.ai.generateJson.mock.calls[n][0].user as string,
    );
    expect(first).not.toContain('thrown away');
    expect(second).toContain('thrown away');
    expect(second).toContain('كاتدرائية');
    expect(h.prisma.quiz.create).not.toHaveBeenCalled();
    expect(readyUpdate(h).degradedReason).toBe(
      'invalid: i6: quotes the Quran, which a generated quiz never does',
    );
    expect(h.limits.releaseGlobal).toHaveBeenCalledTimes(1);
  });

  it('keeps the second attempt when it is clean', async () => {
    const h = await harness({});
    const named = generatedDoc();
    named.items[0].input.options[3].text = 'إسرائيل';
    h.ai.generateJson
      .mockResolvedValueOnce({ data: themePick, usage })
      .mockResolvedValueOnce({ data: named, usage })
      .mockResolvedValueOnce({ data: generatedDoc(), usage })
      .mockResolvedValueOnce({ data: { verdict: 'pass', issues: [] }, usage });
    await h.service.run(job);
    const quiz = h.prisma.quiz.create.mock.calls[0][0].data;
    expect(JSON.stringify(quiz.versions.create[0].doc)).not.toContain(
      'إسرائيل',
    );
    expect(quiz.reviewNotes.promptVersion).toBe(2);
    expect(readyUpdate(h).degradedReason).toBeNull();
  });

  it('gives the pack its rules name when the model names it against the content rules', async () => {
    const h = await harness({});
    h.ai.generateJson
      .mockResolvedValueOnce({
        data: { candidateId: 's1', title: 'ليلة آلهة الكورة' },
        usage,
      })
      .mockResolvedValueOnce({ data: generatedDoc(), usage })
      .mockResolvedValueOnce({ data: { verdict: 'pass', issues: [] }, usage });
    await h.service.run(job);
    const data = readyUpdate(h);
    expect(data.title).toBe('الدوري');
    expect(data.degradedReason).toBe('theme_pick_invalid');
  });

  it('never calls the generator when the global cap is hit', async () => {
    const h = await harness({ reserveGlobal: false });
    h.ai.generateJson.mockResolvedValueOnce({ data: themePick, usage });
    await h.service.run(job);
    expect(h.ai.generateJson).toHaveBeenCalledTimes(1);
    expect(readyUpdate(h).degradedReason).toBe('global_cap');
  });

  it('reuses an already generated quiz instead of generating again', async () => {
    const h = await harness({ pack: { generatedQuizId: 'q-prev' } });
    h.ai.generateJson.mockResolvedValueOnce({ data: themePick, usage });
    await h.service.run(job);
    expect(h.ai.generateJson).toHaveBeenCalledTimes(1);
    const items = h.prisma.aiPackItem.createMany.mock.calls[0][0].data;
    expect(items[0]).toMatchObject({ quizId: 'q-prev', source: 'GENERATED' });
  });

  it('falls back to the rules theme when the model picks an unknown candidate', async () => {
    const h = await harness({});
    h.ai.generateJson
      .mockResolvedValueOnce({
        data: { candidateId: 'nope', title: 'x' },
        usage,
      })
      .mockResolvedValueOnce({ data: generatedDoc(), usage })
      .mockResolvedValueOnce({ data: { verdict: 'pass', issues: [] }, usage });
    await h.service.run(job);
    const data = readyUpdate(h);
    expect(data.title).toBe('الدوري');
    expect(data.subcategoryId).toBe('s1');
    expect(data.degradedReason).toBe('theme_pick_invalid');
  });

  it('fails and refunds the quota when too little content exists', async () => {
    const h = await harness({
      aiAvailable: false,
      picks: [{ id: 'q1', shelf: false, tier: 0 }],
    });
    await h.service.run(job);
    const failed = h.prisma.aiPack.update.mock.calls
      .map((c: any[]) => c[0].data)
      .find((d: any) => d.status === 'FAILED');
    expect(failed.failReason).toBe('not_enough_content');
    expect(h.limits.refundUserQuota).toHaveBeenCalledWith(
      'u1',
      expect.any(Date),
    );
    expect(h.push.send).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ data: { packId: 'pack-1', status: 'FAILED' } }),
    );
  });

  it('builds the theme chosen at request time instead of treating its own pack as a recent theme', async () => {
    const h = await harness({
      aiAvailable: false,
      pack: { subcategoryId: 's1', categoryId: 'c1' },
    });
    h.prisma.aiPack.findMany.mockImplementation(({ where }: any) =>
      Promise.resolve(
        where.id?.not === 'pack-1' ? [] : [{ subcategoryId: 's1' }],
      ),
    );
    await h.service.run(job);
    const data = readyUpdate(h);
    expect(data.subcategoryId).toBe('s1');
    expect(data.title).toBe('الدوري');
  });

  it('skips packs that are no longer pending', async () => {
    const h = await harness({ pack: { status: 'READY' } });
    await h.service.run(job);
    expect(h.prisma.$queryRaw).not.toHaveBeenCalled();
    expect(h.limits.releaseInflight).not.toHaveBeenCalled();
  });
});
