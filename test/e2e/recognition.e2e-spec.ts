import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, setFlags, signUp } from '../kit/actors';
import { expectCode, publishQuiz } from '../kit/content';

export const COVERS = [
  'POST /recognition/handwriting',
  'POST /recognition/voice',
];

const UNKNOWN = '00000000-0000-4000-8000-000000000000';
const PNG = Buffer.from('fake-png-strokes').toString('base64');
const WAV = Buffer.from('RIFF....WAVEfmt ').toString('base64');

describe('recognition (e2e)', () => {
  let t: TestApp;
  let user: Actor;
  let admin: Actor;
  let quiz: Record<string, any>;

  beforeAll(async () => {
    t = await createTestApp();
    [user, admin] = await Promise.all([signUp(t), asAdmin(t)]);
    quiz = await publishQuiz(t, await signUp(t));
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await resetThrottles(t);
    t.ai.respondWith(null);
  });

  /** Each call starts a fresh throttle window: the routes allow four per second. */
  const post = async (who: Actor, path: string, body: object) => {
    await resetThrottles(t);
    return client(t, who).post(path, body);
  };
  const handwriting = (who: Actor, body: object) =>
    post(who, '/recognition/handwriting', {
      imageBase64: PNG,
      mime: 'image/png',
      ...body,
    });
  const reads = (...texts: string[]) =>
    t.ai.respondWith(() => ({
      candidates: texts.map((text, i) => ({ text, confidence: 0.9 - i / 10 })),
    }));

  describe('POST /recognition/handwriting', () => {
    it('401 without a token', async () => {
      expect(
        (
          await client(t).post('/recognition/handwriting', {
            imageBase64: PNG,
            mime: 'image/png',
          })
        ).status,
      ).toBe(401);
    });

    it('503 AI_UNAVAILABLE when no AI provider is configured', async () => {
      expectCode(await handwriting(user, {}), 503, 'AI_UNAVAILABLE');
    });

    it('transcribes the strokes into normalized candidates', async () => {
      reads('Cairo', 'Cairn');
      const res = await handwriting(user, { lang: 'en' });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        candidates: [
          { text: 'Cairo', confidence: 0.9, normalized: 'cairo' },
          { text: 'Cairn', confidence: 0.8, normalized: 'cairn' },
        ],
        matched: null,
        matchedText: null,
      });
      const call = t.ai.calls[t.ai.calls.length - 1];
      expect(call.images).toEqual([{ base64: PNG, mediaType: 'image/png' }]);
      expect(call.tier).toBe('light');
    });

    it('matches against a published item', async () => {
      const ctx = {
        quizId: quiz.id,
        version: quiz.publishedVersion,
        itemId: 'i1',
      };
      reads('الجيزة', 'كايرو');
      const hit = await handwriting(user, ctx);
      expect(hit.status).toBe(201);
      expect(hit.body).toMatchObject({ matched: true, matchedText: 'كايرو' });
      reads('الجيزة');
      const miss = await handwriting(user, ctx);
      expect(miss.body).toMatchObject({ matched: false, matchedText: null });
    });

    it('404 for an unknown quiz, version or item, and for someone else’s draft', async () => {
      reads('القاهرة');
      const v = quiz.publishedVersion;
      expectCode(
        await handwriting(user, { quizId: UNKNOWN, version: 1, itemId: 'i1' }),
        404,
        'NOT_FOUND',
      );
      expectCode(
        await handwriting(user, {
          quizId: quiz.id,
          version: v + 5,
          itemId: 'i1',
        }),
        404,
      );
      expectCode(
        await handwriting(user, { quizId: quiz.id, version: v, itemId: 'i99' }),
        404,
        'NOT_FOUND',
      );
      const draft = await client(t, admin).post('/studio/quizzes', {
        title: 'Draft only',
        format: 'CLASSIC',
      });
      expectCode(
        await handwriting(user, {
          quizId: draft.body.id,
          version: 1,
          itemId: 'i1',
        }),
        404,
      );
    });

    it.each([
      [{ mime: 'image/gif' }],
      [{ imageBase64: 42 }],
      [{ version: 0, quizId: 'q', itemId: 'i1' }],
      [{ lang: 'xx-YY' }],
      [{ extra: true }],
    ])('400 VALIDATION for %j', async (body) => {
      expectCode(await handwriting(user, body), 400, 'VALIDATION');
    });

    it('403 while handwriting_input is off, except for admins', async () => {
      const restore = await setFlags(t, admin, { handwriting_input: false });
      try {
        reads('x');
        expectCode(await handwriting(user, {}), 403, 'FEATURE_UNAVAILABLE');
        expect((await handwriting(admin, {})).status).toBe(201);
      } finally {
        await restore();
      }
      expect((await handwriting(user, {})).status).toBe(201);
    });
  });

  describe('POST /recognition/voice', () => {
    const voice = (who: Actor, body: object) =>
      post(who, '/recognition/voice', {
        audioBase64: WAV,
        mime: 'audio/wav',
        ...body,
      });

    it('401 without a token', async () => {
      expect(
        (
          await client(t).post('/recognition/voice', {
            audioBase64: WAV,
            mime: 'audio/wav',
          })
        ).status,
      ).toBe(401);
    });

    it('503 SPEECH_UNAVAILABLE when speech-to-text is not configured', async () => {
      expectCode(
        await voice(user, { lang: 'ar-EG' }),
        503,
        'SPEECH_UNAVAILABLE',
      );
      expectCode(
        await voice(user, {
          quizId: quiz.id,
          version: quiz.publishedVersion,
          itemId: 'i1',
        }),
        503,
        'SPEECH_UNAVAILABLE',
      );
    });

    it.each([
      [{ mime: 'audio/mpeg' }],
      [{ audioBase64: undefined }],
      [{ itemId: 'x'.repeat(41) }],
      [{ extra: true }],
    ])('400 VALIDATION for %j', async (body) => {
      expectCode(await voice(user, body), 400, 'VALIDATION');
    });

    it('403 while voice_input is off', async () => {
      const restore = await setFlags(t, admin, { voice_input: false });
      try {
        expectCode(await voice(user, {}), 403, 'FEATURE_UNAVAILABLE');
        expectCode(await voice(admin, {}), 503, 'SPEECH_UNAVAILABLE');
      } finally {
        await restore();
      }
    });
  });
});
