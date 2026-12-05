import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { QuizFormat } from '@prisma/client';
import {
  makeFlags,
  makePrisma,
  makeQueue,
  makeRedis,
} from '../../test/kit/mocks';
import { JsonSchemaService } from '../common/schema/json-schema.service';
import { AiUnavailableException } from '../common/exceptions/ai-unavailable.exception';
import { QUEUES } from '../queue/queue.constants';
import { VOICES } from '../tts/voices';
import { contentHash, StudioService } from './studio.service';
import type { QuizDocument } from '../quiz/quiz-document';
import { hasTashkil, stripMarks } from '../content-policy/policy-text';

const usage = {
  model: 'm',
  inputTokens: 1,
  outputTokens: 1,
  cacheRead: 0,
  cacheWrite: 0,
};

async function expectCode(
  p: Promise<unknown>,
  type: new (...args: any[]) => HttpException,
  code: string,
) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(type);
  expect(((err as HttpException).getResponse() as { code: string }).code).toBe(
    code,
  );
}

const classicDoc = (n = 2): QuizDocument => ({
  version: 1,
  format: 'CLASSIC',
  settings: { defaultInput: 'typed', allowedInputs: ['typed'] },
  items: Array.from({ length: n }, (_, i) => ({
    id: `i${i + 1}`,
    prompt: { kind: 'text', text: `Q${i + 1}` },
    input: { kind: 'typed' },
    answer: { canonical: `a${i + 1}` },
  })),
});

function harness(
  opts: {
    aiAvailable?: boolean;
    flags?: Record<string, boolean>;
    quiz?: Record<string, unknown> | null;
    user?: Record<string, unknown> | null;
    limits?: Record<string, unknown>;
  } = {},
) {
  const prisma = makePrisma({
    quiz: {
      findUnique: jest.fn().mockResolvedValue(
        opts.quiz === undefined
          ? {
              id: 'q1',
              authorId: 'u1',
              format: 'CLASSIC',
              lang: 'ar-EG',
              difficulty: 'MEDIUM',
              draftVersion: 1,
              title: 'Untitled',
            }
          : opts.quiz,
      ),
      update: jest.fn().mockResolvedValue({}),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    quizVersion: {
      upsert: jest.fn().mockResolvedValue({}),
      findUnique: jest.fn(),
    },
    user: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          opts.user === undefined
            ? { trustLevel: 0, isAdmin: false, isGuest: false }
            : opts.user,
        ),
    },
  });
  const redis = makeRedis();
  redis.client.decr = jest.fn((k: string) => {
    const n = Number(redis.store.kv.get(k) ?? 0) - 1;
    redis.store.kv.set(k, String(n));
    return Promise.resolve(n);
  });
  const flags = makeFlags(opts.flags);
  const ai = {
    isAvailable: jest.fn().mockReturnValue(opts.aiAvailable ?? true),
    generateJson: jest.fn(),
  };
  const tts = { synthesize: jest.fn() };
  const stt = { recognize: jest.fn() };
  const media = {
    imageForVision: jest
      .fn()
      .mockResolvedValue({ base64: 'AAA', mediaType: 'image/webp' }),
    createFromBuffer: jest.fn().mockResolvedValue({
      id: '12345678-aaaa-bbbb-cccc-1234567890ab',
    }),
    urlsFor: jest.fn().mockResolvedValue({ original: 'http://x/a.mp3' }),
  };
  const queues = makeQueue();
  const schema = new JsonSchemaService();
  const quizzes = {
    validateDocumentSchemaOnly: (doc: unknown, format: QuizFormat) => {
      const errors = schema.validate('quiz-document', doc);
      if ((doc as { format?: string })?.format !== format)
        errors.push('format mismatch');
      return errors;
    },
  };
  const entitlements = {
    limitsFor: jest.fn().mockResolvedValue(
      opts.limits ?? {
        aiDraftsPerDay: 3,
        capabilities: { unlimitedAiDrafts: false },
      },
    ),
  };
  const service = new StudioService(
    prisma as any,
    redis as any,
    flags as any,
    ai as any,
    tts as any,
    stt as any,
    media as any,
    queues as any,
    quizzes as any,
    entitlements as any,
  );
  return { service, prisma, redis, ai, tts, stt, media, queues };
}

describe('StudioService', () => {
  it('registers the pre-review worker', () => {
    const h = harness();
    expect(h.queues.processors.has(QUEUES.PRE_REVIEW)).toBe(true);
  });

  describe('aliases', () => {
    it('without the AI returns rule variants only and reports ai=false', async () => {
      const h = harness({ aiAvailable: false });
      const out = await h.service.aliases({
        items: [{ canonical: ' عبد الله ' }],
      });
      expect(out.ai).toBe(false);
      expect(out.items[0]).toMatchObject({
        id: 'item-1',
        canonical: 'عبد الله',
      });
      expect(out.items[0].suggestions).toContainEqual({
        text: 'عبدالله',
        source: 'rule',
      });
      expect(h.ai.generateJson).not.toHaveBeenCalled();
    });

    it('merges AI aliases per item id and survives an AI failure', async () => {
      const h = harness();
      h.ai.generateJson.mockResolvedValueOnce({
        data: { items: [{ id: 'x', aliases: ['Cairo', 7] }] },
        usage,
      });
      const out = await h.service.aliases({
        lang: 'ar-EG',
        items: [{ id: 'x', canonical: 'القاهرة' }],
      });
      expect(out.ai).toBe(true);
      expect(out.items[0].suggestions).toEqual(
        expect.arrayContaining([
          { text: 'Cairo', source: 'ai' },
          { text: '7', source: 'ai' },
        ]),
      );
      h.ai.generateJson.mockRejectedValueOnce(new Error('boom'));
      const fallback = await h.service.aliases({
        items: [{ id: 'x', canonical: 'القاهرة' }],
      });
      expect(fallback.ai).toBe(true);
      expect(
        fallback.items[0].suggestions.every((s) => s.source === 'rule'),
      ).toBe(true);
    });

    it('never offers an alias the content rules refuse', async () => {
      const h = harness();
      h.ai.generateJson.mockResolvedValueOnce({
        data: {
          items: [{ id: 'x', aliases: ['Palestine', 'Israel', 'إسرائيل'] }],
        },
        usage,
      });
      const out = await h.service.aliases({
        items: [{ id: 'x', canonical: 'فلسطين' }],
      });
      expect(out.items[0].suggestions.filter((s) => s.source === 'ai')).toEqual(
        [{ text: 'Palestine', source: 'ai' }],
      );
    });

    it('useAi=false skips the AI even when it is available', async () => {
      const h = harness();
      const out = await h.service.aliases({
        items: [{ canonical: 'x' }],
        useAi: false,
      });
      expect(out.ai).toBe(false);
      expect(h.ai.generateJson).not.toHaveBeenCalled();
    });
  });

  describe('grid', () => {
    it('gridSlots numbers runs', () => {
      const out = harness().service.gridSlots({
        rows: 3,
        cols: 3,
        cells: [{ row: 1, col: 1, block: true }],
      });
      expect(out.numbers.map((n) => n.number)).toEqual([1, 2, 3]);
      expect(out.slots).toHaveLength(4);
    });

    it('gridClues keeps known ids with string clues, trimmed and capped', async () => {
      const h = harness();
      h.ai.generateJson.mockResolvedValueOnce({
        data: {
          clues: [
            { id: 'w1', clue: ' clue ' },
            { id: 'w2', clue: 'y'.repeat(250) },
            { id: 'nope', clue: 'z' },
            { id: 'w1', clue: null },
          ],
        },
        usage,
      });
      const out = await h.service.gridClues({
        words: [
          { id: 'w1', answer: 'a' },
          { id: 'w2', answer: 'b' },
        ],
      });
      expect(out.clues).toEqual([
        { id: 'w1', clue: 'clue' },
        { id: 'w2', clue: 'y'.repeat(200) },
      ]);
    });

    it('gridClues drops a clue the content rules refuse', async () => {
      const h = harness();
      h.ai.generateJson.mockResolvedValueOnce({
        data: {
          clues: [
            { id: 'w1', clue: 'إله الحرب عند الإغريق' },
            { id: 'w2', clue: 'عاصمة مصر' },
          ],
        },
        usage,
      });
      const out = await h.service.gridClues({
        words: [
          { id: 'w1', answer: 'a' },
          { id: 'w2', answer: 'b' },
        ],
      });
      expect(out.clues).toEqual([{ id: 'w2', clue: 'عاصمة مصر' }]);
    });

    it('gridClues propagates AI unavailability', async () => {
      const h = harness();
      h.ai.generateJson.mockRejectedValueOnce(new AiUnavailableException());
      await expectCode(
        h.service.gridClues({ words: [{ id: 'w', answer: 'a' }] }),
        ServiceUnavailableException,
        'AI_UNAVAILABLE',
      );
    });
  });

  describe('suggestFromImage', () => {
    it('clamps the reply and fills defaults', async () => {
      const h = harness();
      h.ai.generateJson.mockResolvedValueOnce({
        data: {
          aliases: Array.from({ length: 15 }, (_, i) => `a${i}`),
          tags: 'not-an-array',
          decoys: ['1', '2', '3', '4', '5', '6'],
          confidence: 'high',
        },
        usage,
      });
      const out = await h.service.suggestFromImage('u1', 'm1', {});
      expect(h.media.imageForVision).toHaveBeenCalledWith('u1', 'm1');
      expect(out).toMatchObject({
        subject: '',
        answer: '',
        prompt: '',
        tags: [],
        notes: null,
        confidence: 0,
      });
      expect(out.aliases).toHaveLength(10);
      expect(out.decoys).toHaveLength(5);
      h.ai.generateJson.mockResolvedValueOnce({
        data: { confidence: -3 },
        usage,
      });
      expect(
        (await h.service.suggestFromImage('u1', 'm1', {})).confidence,
      ).toBe(0);
    });
  });

  describe('suggestFromImage under the content rules', () => {
    it('proposes no item about what they refuse, and says where', async () => {
      const h = harness();
      h.ai.generateJson.mockResolvedValueOnce({
        data: {
          subject: 'A flag',
          answer: 'Israel',
          prompt: 'Whose flag is this?',
          confidence: 0.9,
        },
        usage,
      });
      const err = await h.service.suggestFromImage('u1', 'm1', {}).then(
        () => null,
        (e: unknown) => e as HttpException,
      );
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err!.getResponse()).toMatchObject({
        code: 'CONTENT_POLICY',
        errors: [
          {
            rule: 'palestine',
            code: 'israel_named',
            path: 'answer',
            term: 'Israel',
          },
        ],
      });
    });

    it('keeps the item and leaves out the aliases, tags and decoys they refuse', async () => {
      const h = harness();
      h.ai.generateJson.mockResolvedValueOnce({
        data: {
          subject: 'Dome of the Rock',
          answer: 'قبة الصخرة',
          prompt: 'ما اسم هذا المعلم؟',
          aliases: ['Dome of the Rock', 'مسجد قبة الصخرة'],
          tags: ['القدس', 'فلسطين', 'israel'],
          decoys: ['المسجد الأموي', 'تل أبيب'],
          notes: 'In Jerusalem, Israel',
          confidence: 0.8,
        },
        usage,
      });
      const out = await h.service.suggestFromImage('u1', 'm1', {});
      expect(out).toMatchObject({
        answer: 'قبة الصخرة',
        aliases: ['Dome of the Rock', 'مسجد قبة الصخرة'],
        tags: ['القدس', 'فلسطين'],
        decoys: ['المسجد الأموي'],
        notes: null,
        confidence: 0.8,
      });
    });
  });

  describe('imports', () => {
    it('parseText picks CSV by kind or by a header line, else paste', () => {
      const s = harness().service;
      const csv = 'question,answer\nمصر,القاهرة\n';
      expect(s.parseText({ text: csv }).items).toEqual([
        { prompt: 'مصر', answer: 'القاهرة', aliases: [], hint: undefined },
      ]);
      expect(s.parseText({ text: csv, kind: 'paste' }).items).toHaveLength(2);
      expect(s.parseText({ text: 'a - b\nc - d' })).toEqual({
        items: [
          { prompt: 'a', answer: 'b', aliases: [] },
          { prompt: 'c', answer: 'd', aliases: [] },
        ],
        suggestedFormat: 'CLASSIC',
      });
      expect(s.parseText({ text: '' })).toEqual({
        items: [],
        suggestedFormat: 'CLASSIC',
      });
    });

    it('parseText suggests MULTIPLE_CHOICE only when every item has options', () => {
      const s = harness().service;
      const out = s.parseText({
        text: 'Biggest planet?\na) Mars\nb) Jupiter *\nSecond?\na) x\nb) y ✓',
      });
      expect(out.suggestedFormat).toBe('MULTIPLE_CHOICE');
      expect(out.items[0]).toMatchObject({
        prompt: 'Biggest planet?',
        answer: 'Jupiter',
        correctIndex: 1,
      });
    });

    it('itemsToDocument builds MCQ items only from items with two or more options', () => {
      const doc = harness().service.itemsToDocument(
        [
          {
            prompt: 'p',
            answer: 'b',
            aliases: [],
            options: ['a', 'b'],
            correctIndex: 1,
            hint: 'h',
          },
          { prompt: 'q', answer: 'x', aliases: [], options: ['x'] },
          { prompt: '', answer: 'y', aliases: [], options: ['y', 'z'] },
        ],
        'MULTIPLE_CHOICE',
      );
      expect(doc.items).toHaveLength(2);
      expect(doc.items[0]).toEqual({
        id: 'i1',
        prompt: { kind: 'text', text: 'p' },
        input: {
          kind: 'mcq',
          options: [
            { id: 'i1o1', text: 'a' },
            { id: 'i1o2', text: 'b' },
          ],
          correctOptionId: 'i1o2',
        },
        hint: 'h',
      });
      expect(doc.items[1].prompt.text).toBe('y');
      expect(doc.items[1].input.correctOptionId).toBe('i2o1');
    });

    it('itemsToDocument numbers answer-only lists and adds a hint column when needed', () => {
      const s = harness().service;
      const list = s.itemsToDocument(
        [
          { prompt: '', answer: 'a', aliases: [] },
          { prompt: '', answer: 'b', aliases: ['bb'] },
        ],
        'CLASSIC',
      );
      expect(list.items.map((i) => i.prompt.text)).toEqual(['1', '2']);
      expect(list.columns).toBeUndefined();
      expect(list.settings.timeLimitSec).toBe(60);
      const hinted = s.itemsToDocument(
        [
          { prompt: 'p', answer: 'a', aliases: [], hint: 'h' },
          { prompt: '', answer: 'b', aliases: [] },
        ],
        'GRID',
      );
      expect(hinted.format).toBe('CLASSIC');
      expect(hinted.columns).toEqual([{ key: 'hint', label: 'Hint' }]);
      expect(hinted.items[0].columns).toEqual({ hint: 'h' });
      expect(hinted.items[1].prompt.text).toBe('2');
    });

    it('importPhoto normalises the vision reply', async () => {
      const h = harness();
      h.ai.generateJson.mockResolvedValueOnce({
        data: { items: [{ answer: 'x' }, { prompt: 'p', answer: 'y' }] },
        usage,
      });
      const out = await h.service.importPhoto({
        imageBase64: 'AAA',
        mime: 'image/jpeg',
      });
      expect(out.items).toEqual([
        { prompt: '', answer: 'x', aliases: [], hint: undefined },
        { prompt: 'p', answer: 'y', aliases: [], hint: undefined },
      ]);
      expect(out.skipped).toBe(0);
      expect(h.ai.generateJson.mock.calls[0][0].images).toEqual([
        { base64: 'AAA', mediaType: 'image/jpeg' },
      ]);
    });

    it('importPhoto leaves out the lines the content rules refuse and counts them', async () => {
      const h = harness();
      h.ai.generateJson.mockResolvedValueOnce({
        data: {
          items: [
            { prompt: 'عاصمة مصر', answer: 'القاهرة' },
            { prompt: 'عاصمة إسرائيل', answer: 'x' },
            { prompt: 'كبير آلهة الإغريق', answer: 'y' },
            { prompt: 'p', answer: 'z', aliases: ['Zeus'] },
            { prompt: 'أين كاتدرائية نوتردام؟', answer: 'باريس' },
          ],
        },
        usage,
      });
      const out = await h.service.importPhoto({
        imageBase64: 'AAA',
        mime: 'image/jpeg',
      });
      // A doubtful word (a cathedral as a place) is the creator's to keep.
      expect(out.items.map((i) => i.answer)).toEqual(['القاهرة', 'باريس']);
      expect(out.skipped).toBe(3);
    });

    it('importVoice splits the transcript on spoken separators', async () => {
      const h = harness();
      h.stt.recognize.mockResolvedValueOnce([
        { text: 'مصر - القاهرة، السعودية - الرياض then Lebanon - Beirut' },
      ]);
      const out = await h.service.importVoice({
        audioBase64: Buffer.from('x').toString('base64'),
        mime: 'audio/wav',
      });
      expect(out.items.map((i) => i.answer)).toEqual([
        'القاهرة',
        'الرياض',
        'Beirut',
      ]);
      expect(h.stt.recognize.mock.calls[0][2]).toBe('ar-EG');
      h.stt.recognize.mockResolvedValueOnce([]);
      expect(
        await h.service.importVoice({ audioBase64: '', mime: 'audio/wav' }),
      ).toEqual({ items: [], transcript: '' });
    });
  });

  describe('aiDraft', () => {
    const dto = { topic: 'Capitals' };

    it('is refused when the flag is off, the quiz is unknown or not the caller’s', async () => {
      await expectCode(
        harness({ flags: { ai_drafts: false } }).service.aiDraft(
          'u1',
          'q1',
          dto,
        ),
        ForbiddenException,
        'AI_DRAFTS_OFF',
      );
      await expectCode(
        harness({ quiz: null }).service.aiDraft('u1', 'q1', dto),
        NotFoundException,
        'QUIZ_NOT_FOUND',
      );
      await expectCode(
        harness().service.aiDraft('u2', 'q1', dto),
        ForbiddenException,
        'QUIZ_ACCESS_DENIED',
      );
    });

    it('guests are refused before any quota or AI use', async () => {
      const h = harness({ user: { isGuest: true, trustLevel: 0 } });
      await expectCode(
        h.service.aiDraft('u1', 'q1', dto),
        ForbiddenException,
        'GUEST_RESTRICTED',
      );
      expect(h.ai.generateJson).not.toHaveBeenCalled();
    });

    it('enforces the daily quota by trust level and plan, and gives back the refused unit', async () => {
      const h = harness();
      h.ai.generateJson.mockResolvedValue({ data: classicDoc(), usage });
      for (let i = 0; i < 3; i++) await h.service.aiDraft('u1', 'q1', dto);
      await expectCode(
        h.service.aiDraft('u1', 'q1', dto),
        ForbiddenException,
        'AI_DRAFT_QUOTA',
      );
      const key = [...h.redis.store.kv.keys()].find((k) =>
        k.startsWith('quota:ai-draft:u1:'),
      )!;
      expect(h.redis.store.kv.get(key)).toBe('3');
      expect(h.redis.client.expire).toHaveBeenCalledWith(key, 36 * 3600);
      expect(h.prisma.clientEvent.create).toHaveBeenCalledTimes(1);
      expect(h.prisma.clientEvent.create).toHaveBeenCalledWith({
        data: {
          userId: 'u1',
          name: 'srv.ai_draft_quota',
          props: { limit: 3 },
          ts: expect.any(Date),
        },
      });

      const trusted = harness({
        user: { trustLevel: 2, isAdmin: false, isGuest: false },
      });
      trusted.ai.generateJson.mockResolvedValue({ data: classicDoc(), usage });
      for (let i = 0; i < 30; i++)
        await trusted.service.aiDraft('u1', 'q1', dto);
      await expectCode(
        trusted.service.aiDraft('u1', 'q1', dto),
        ForbiddenException,
        'AI_DRAFT_QUOTA',
      );

      const pro = harness({
        limits: {
          aiDraftsPerDay: 50,
          capabilities: { unlimitedAiDrafts: true },
        },
      });
      pro.ai.generateJson.mockResolvedValue({ data: classicDoc(), usage });
      for (let i = 0; i < 40; i++) await pro.service.aiDraft('u1', 'q1', dto);

      const admin = harness({
        user: { trustLevel: 0, isAdmin: true, isGuest: false },
      });
      admin.ai.generateJson.mockResolvedValue({ data: classicDoc(), usage });
      for (let i = 0; i < 5; i++) await admin.service.aiDraft('u1', 'q1', dto);
      expect(admin.redis.client.incr).not.toHaveBeenCalled();
    });

    it('a failed AI call gives its quota unit back; concurrent calls still share the limit', async () => {
      const h = harness();
      const used = () => {
        const key = [...h.redis.store.kv.keys()].find((k) =>
          k.startsWith('quota:ai-draft:u1:'),
        );
        return key ? Number(h.redis.store.kv.get(key)) : 0;
      };
      h.ai.generateJson.mockRejectedValue(new AiUnavailableException());
      for (let i = 0; i < 5; i++)
        await expect(h.service.aiDraft('u1', 'q1', dto)).rejects.toBeInstanceOf(
          AiUnavailableException,
        );
      expect(used()).toBe(0);

      h.ai.generateJson.mockResolvedValue({ data: classicDoc(), usage });
      const results = await Promise.allSettled(
        [1, 2, 3, 4, 5].map(() => h.service.aiDraft('u1', 'q1', dto)),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
      expect(used()).toBe(3);

      // A reply that arrives but is unusable still spent the provider call.
      const bad = harness();
      bad.ai.generateJson.mockResolvedValueOnce({
        data: { items: [{ prompt: 'no input' }] },
        usage,
      });
      await expect(bad.service.aiDraft('u1', 'q1', dto)).rejects.toThrow();
      const badKey = [...bad.redis.store.kv.keys()].find((k) =>
        k.startsWith('quota:ai-draft:u1:'),
      )!;
      expect(bad.redis.store.kv.get(badKey)).toBe('1');
    });

    it('coerces the reply, saves the draft and renames an Untitled quiz', async () => {
      const h = harness();
      const reply = classicDoc(3) as any;
      reply.format = 'GRID';
      delete reply.version;
      reply.items[1].id = '';
      h.ai.generateJson.mockResolvedValueOnce({ data: reply, usage });
      const out = await h.service.aiDraft('u1', 'q1', {
        ...dto,
        inputKinds: ['typed', 'drag_order'],
      });
      expect(out.doc.format).toBe('CLASSIC');
      expect(out.doc.version).toBe(1);
      expect(out.doc.items.map((i) => i.id)).toEqual(['i1', 'i2', 'i3']);
      expect(out.problems).toEqual([]);
      const prompt = h.ai.generateJson.mock.calls[0][0].user as string;
      expect(prompt).toContain('Allowed inputs: typed\n');
      expect(prompt).toContain('Items: 10');
      expect(h.prisma.quizVersion.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { quizId_version: { quizId: 'q1', version: 1 } },
        }),
      );
      expect(h.prisma.quiz.update).toHaveBeenCalledWith({
        where: { id: 'q1' },
        data: { isAiGenerated: true, title: 'Capitals' },
      });
    });

    it('refuses a topic or instructions against the content rules before any quota or AI use', async () => {
      const h = harness();
      for (const bad of [
        { topic: 'مدن إسرائيل' },
        { topic: 'Greek gods of Olympus' },
        { topic: 'Capitals', instructions: 'اسأل عن الكريسماس' },
      ]) {
        await expectCode(
          h.service.aiDraft('u1', 'q1', bad),
          BadRequestException,
          'CONTENT_POLICY',
        );
      }
      expect(h.ai.generateJson).not.toHaveBeenCalled();
      expect(h.redis.store.kv.size).toBe(0);
      const err = await h.service
        .aiDraft('u1', 'q1', { topic: 'مدن إسرائيل' })
        .catch((e: HttpException) => e.getResponse());
      expect(err).toMatchObject({
        errors: [{ code: 'israel_named', path: 'topic' }],
      });
    });

    it('saves the draft with its ayahs vowelled and reports what the rules found', async () => {
      const h = harness();
      const reply = classicDoc(3);
      reply.items[0].prompt.text =
        'في أي سورة جاء قوله تعالى: «إنا أعطيناك الكوثر»؟';
      reply.items[1].prompt.text = 'في أي مدينة تقع كاتدرائية نوتردام؟';
      reply.items[2].prompt.text = 'من هو زيوس؟';
      h.ai.generateJson.mockResolvedValueOnce({ data: reply, usage });
      const out = await h.service.aiDraft('u1', 'q1', dto);
      const vowelled = out.doc.items[0].prompt.text!;
      expect(hasTashkil(vowelled)).toBe(true);
      expect(stripMarks(vowelled)).toBe(
        'في أي سورة جاء قوله تعالى: «إنا أعطيناك الكوثر»؟',
      );
      const saved = (h.prisma.quizVersion.upsert as jest.Mock).mock.calls[0][0];
      expect(saved.update.doc).toEqual(out.doc);
      expect(saved.create.doc).toEqual(out.doc);
      expect(out.policy.ayahs).toEqual([]);
      expect(out.policy.violations).toEqual([
        expect.objectContaining({
          rule: 'religion',
          code: 'other_god',
          itemId: 'i3',
          term: 'زيوس',
        }),
      ]);
      expect(out.policy.notes).toEqual([
        expect.objectContaining({ code: 'other_religion', itemId: 'i2' }),
      ]);
    });

    it('rejects a reply that fails the schema', async () => {
      const h = harness();
      h.ai.generateJson.mockResolvedValueOnce({
        data: { items: [{ prompt: 'no input' }] },
        usage,
      });
      await expectCode(
        h.service.aiDraft('u1', 'q1', dto),
        BadRequestException,
        'AI_DRAFT_INVALID',
      );
      expect(h.prisma.quizVersion.upsert).not.toHaveBeenCalled();
    });
  });

  describe('voices and tts', () => {
    it('voices returns the catalogue', () => {
      expect(harness().service.voices()).toBe(VOICES);
    });

    it('renderTts stores the audio and returns a media ref', async () => {
      const h = harness();
      h.tts.synthesize.mockResolvedValueOnce(Buffer.from('mp3data'));
      const out = await h.service.renderTts('u1', {
        text: 'hi',
        lang: 'en',
        voice: 'en-US-GuyNeural',
        style: 'cheerful',
      });
      expect(h.tts.synthesize).toHaveBeenCalledWith(
        'hi',
        'en',
        'en-US-GuyNeural',
        'cheerful',
      );
      expect(out).toEqual({
        assetId: '12345678-aaaa-bbbb-cccc-1234567890ab',
        mime: 'audio/mpeg',
        bytes: 7,
        url: 'http://x/a.mp3',
        mediaRef: {
          id: 'tts-12345678',
          assetId: '12345678-aaaa-bbbb-cccc-1234567890ab',
          kind: 'audio',
        },
      });
    });
  });

  describe('runPreReview', () => {
    const job = { data: { quizId: 'q1', version: 1 } } as any;
    const row = (status = 'REVIEW') => ({
      doc: classicDoc(),
      quiz: { status, title: 'T', lang: 'en', authorId: 'u1' },
    });

    it('does nothing unless the quiz is still in REVIEW', async () => {
      const h = harness();
      (h.prisma.quizVersion.findUnique as jest.Mock).mockResolvedValue(
        row('LAB'),
      );
      await h.queues.run(QUEUES.PRE_REVIEW, job);
      expect(h.prisma.quiz.update).not.toHaveBeenCalled();
    });

    it('a pass leaves notes for the admins and the quiz in REVIEW', async () => {
      const h = harness();
      (h.prisma.quizVersion.findUnique as jest.Mock).mockResolvedValue(row());
      h.ai.generateJson.mockResolvedValueOnce({
        data: { verdict: 'pass', issues: [] },
        usage,
      });
      await h.service.runPreReview(job);
      const data = (h.prisma.quiz.update as jest.Mock).mock.calls[0][0].data;
      expect(data.status).toBeUndefined();
      expect(data.contentHash).toBe(contentHash(classicDoc()));
      expect(data.reviewNotes.ai.verdict).toBe('pass');
      expect(data.reviewNotes.verdict).toBe('pass');
    });

    it('a flag, or a live duplicate, is noted for the admins', async () => {
      const flagged = harness();
      (flagged.prisma.quizVersion.findUnique as jest.Mock).mockResolvedValue(
        row(),
      );
      flagged.ai.generateJson.mockResolvedValueOnce({
        data: { verdict: 'flag', issues: [{ note: 'x' }] },
        usage,
      });
      await flagged.service.runPreReview(job);
      const flaggedData = (flagged.prisma.quiz.update as jest.Mock).mock
        .calls[0][0].data;
      expect(flaggedData.status).toBeUndefined();
      expect(flaggedData.reviewNotes.verdict).toBe('flag');

      const dup = harness();
      (dup.prisma.quizVersion.findUnique as jest.Mock).mockResolvedValue(row());
      (dup.prisma.quiz.findFirst as jest.Mock).mockResolvedValue({
        id: 'q0',
        title: 'Original',
      });
      dup.ai.generateJson.mockResolvedValueOnce({
        data: { verdict: 'pass', issues: [] },
        usage,
      });
      await dup.service.runPreReview(job);
      const data = (dup.prisma.quiz.update as jest.Mock).mock.calls[0][0].data;
      expect(data.status).toBeUndefined();
      expect(data.reviewNotes.verdict).toBe('flag');
      expect(data.reviewNotes.duplicateOf).toEqual({
        id: 'q0',
        title: 'Original',
      });
    });

    it('keeps what the content rules found at publish, flagged whatever the model says', async () => {
      const policy = {
        violations: [
          {
            rule: 'religion',
            code: 'other_god',
            path: 'items[0].prompt.text',
            itemId: 'i1',
            term: 'زيوس',
            message: 'x',
          },
        ],
        notes: [],
        checkedAt: '2026-12-05T00:00:00.000Z',
      };
      const stored = (reviewNotes: unknown) => ({
        ...row(),
        quiz: { ...row().quiz, reviewNotes },
      });
      const h = harness();
      (h.prisma.quizVersion.findUnique as jest.Mock).mockResolvedValue(
        stored({ policy, verdict: 'flag' }),
      );
      h.ai.generateJson.mockResolvedValueOnce({
        data: { verdict: 'pass', issues: [] },
        usage,
      });
      await h.service.runPreReview(job);
      const data = (h.prisma.quiz.update as jest.Mock).mock.calls[0][0].data;
      expect(data.reviewNotes.policy).toEqual(policy);
      expect(data.reviewNotes.ai.verdict).toBe('pass');
      expect(data.reviewNotes.verdict).toBe('flag');

      // With the AI down the notes are still there, and still flagged.
      const down = harness();
      (down.prisma.quizVersion.findUnique as jest.Mock).mockResolvedValue(
        stored({ policy, verdict: 'flag' }),
      );
      down.ai.generateJson.mockRejectedValueOnce(new Error('overloaded'));
      await down.service.runPreReview(job);
      const kept = (down.prisma.quiz.update as jest.Mock).mock.calls[0][0].data;
      expect(kept.reviewNotes.policy).toEqual(policy);
      expect(kept.reviewNotes.verdict).toBe('flag');

      // A clean report, or a doubtful word alone, flags nothing.
      const clean = harness();
      const quiet = {
        violations: [],
        notes: [{ code: 'other_religion', path: 'title' }],
        checkedAt: policy.checkedAt,
      };
      (clean.prisma.quizVersion.findUnique as jest.Mock).mockResolvedValue(
        stored({ policy: quiet }),
      );
      clean.ai.generateJson.mockResolvedValueOnce({
        data: { verdict: 'pass', issues: [] },
        usage,
      });
      await clean.service.runPreReview(job);
      const passed = (clean.prisma.quiz.update as jest.Mock).mock.calls[0][0]
        .data;
      expect(passed.reviewNotes.policy).toEqual(quiet);
      expect(passed.reviewNotes.verdict).toBe('pass');
    });

    it('an AI failure is noted and leaves the decision to the admins', async () => {
      const h = harness();
      (h.prisma.quizVersion.findUnique as jest.Mock).mockResolvedValue(row());
      h.ai.generateJson.mockRejectedValueOnce(new Error('overloaded'));
      await h.service.runPreReview(job);
      const data = (h.prisma.quiz.update as jest.Mock).mock.calls[0][0].data;
      expect(data.status).toBeUndefined();
      expect(data.reviewNotes.aiError).toBe('overloaded');
    });
  });
});
