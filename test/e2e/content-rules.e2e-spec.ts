import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, setFlags, signUp } from '../kit/actors';
import { taxonomy, until } from '../kit/content';
import { classicDoc, expectCoded } from '../kit/quiz-studio';
import type { GenerateOptions } from '../../src/ai/ai.service';
import { hasTashkil, stripMarks } from '../../src/content-policy/policy-text';
import { THEME_SYSTEM, VERIFY_SYSTEM } from '../../src/pack/pack.prompts';
import type { QuizDocument } from '../../src/quiz/quiz-document';
import { DRAFT_SYSTEM } from '../../src/studio/ai-draft.prompts';

export const COVERS = [
  'POST /studio/quizzes',
  'PUT /studio/quizzes/{id}/draft',
  'GET /studio/quizzes/{id}',
  'POST /studio/quizzes/{id}/publish',
  'POST /studio/quizzes/{id}/ai-draft',
  'POST /packs/ai',
  'GET /packs/ai/{id}',
  'PATCH /auth/me',
  'GET /maps/{ref}',
];

type Json = Record<string, any>;

const AYAH = 'في أي سورة جاء قوله تعالى: «إنا أعطيناك الكوثر»؟';

/** A CLASSIC document whose first questions are the ones given. */
function docWith(...prompts: string[]): QuizDocument {
  const doc = classicDoc(Math.max(3, prompts.length));
  prompts.forEach((text, i) => {
    doc.items[i].prompt = { kind: 'text', text };
  });
  return doc;
}

describe('content rules (e2e)', () => {
  let t: TestApp;
  let author: Actor;

  const as = (who: Actor | object) => client(t, who);
  const newDraft = async (who: Actor, body: Json = {}): Promise<Json> => {
    const res = await as(who).post('/studio/quizzes', {
      title: 'قواعد المحتوى',
      format: 'CLASSIC',
      lang: 'ar-EG',
      ...body,
    });
    if (res.status !== 201)
      throw new Error(`create ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };

  beforeAll(async () => {
    t = await createTestApp();
    author = await signUp(t);
  });
  afterAll(() => t.close());
  beforeEach(() => resetThrottles(t));
  afterEach(() => t.ai.respondWith(null));

  describe('a title, a description and tags', () => {
    it('are refused on create, with the place and the rule', async () => {
      const res = await as(author).post('/studio/quizzes', {
        title: 'عواصم إسرائيل',
        format: 'CLASSIC',
      });
      expectCoded(res, 400, 'CONTENT_POLICY');
      expect(res.body.message).toEqual(expect.any(String));
      expect(res.body.errors).toEqual([
        {
          rule: 'palestine',
          code: 'israel_named',
          path: 'title',
          term: 'إسرائيل',
          message: expect.stringContaining('title'),
        },
      ]);
    });

    it('are refused on save, and the draft keeps what it had', async () => {
      const d = await newDraft(author);
      const tags = await as(author).put(`/studio/quizzes/${d.id}/draft`, {
        tags: ['كورة', 'christmas'],
      });
      expectCoded(tags, 400, 'CONTENT_POLICY');
      expect(tags.body.errors[0]).toMatchObject({
        rule: 'religion',
        code: 'other_feast',
        path: 'tags[1]',
      });
      expectCoded(
        await as(author).put(`/studio/quizzes/${d.id}/draft`, {
          description: 'أسئلة عن آلهة الإغريق',
        }),
        400,
        'CONTENT_POLICY',
      );
      const read = await as(author).get(`/studio/quizzes/${d.id}`);
      expect(read.body.tags).toEqual([]);
      expect(read.body.description ?? null).toBeNull();
      // The Quran's own name for the children of Ya'qub is no finding.
      const ok = await as(author).put(`/studio/quizzes/${d.id}/draft`, {
        title: 'قصص بني إسرائيل في القرآن',
      });
      expect(ok.status).toBe(200);
    });
  });

  describe('a document', () => {
    it('is saved as written and reported on the draft read', async () => {
      const doc = docWith(
        'ما عاصمة إسرائيل؟',
        'في أي مدينة تقع كاتدرائية نوتردام؟',
        AYAH,
      );
      const d = await newDraft(author, { doc });
      const read = await as(author).get(`/studio/quizzes/${d.id}`);
      expect(read.status).toBe(200);
      expect(read.body.doc.items[0].prompt.text).toBe('ما عاصمة إسرائيل؟');
      const { policy } = read.body;
      expect(policy.violations).toEqual([
        expect.objectContaining({
          rule: 'palestine',
          code: 'israel_named',
          path: 'items[0].prompt.text',
          itemId: 'i1',
        }),
      ]);
      expect(policy.notes).toEqual([
        expect.objectContaining({
          rule: 'religion',
          code: 'other_religion',
          itemId: 'i2',
        }),
      ]);
      expect(policy.ayahs).toEqual([
        {
          path: 'items[2].prompt.text',
          itemId: 'i3',
          before: AYAH,
          after: expect.any(String),
        },
      ]);
      expect(stripMarks(policy.ayahs[0].after)).toBe(AYAH);
    });

    it('that names Israel is never published, to the admins or as a private pack', async () => {
      const d = await newDraft(author, { doc: docWith('ما عاصمة إسرائيل؟') });
      for (const body of [{}, { visibility: 'private' }]) {
        const res = await as(author).post(
          `/studio/quizzes/${d.id}/publish`,
          body,
        );
        expectCoded(res, 400, 'CONTENT_POLICY');
        expect(res.body.errors).toEqual([
          expect.objectContaining({ code: 'israel_named', itemId: 'i1' }),
        ]);
      }
      const row = await t.prisma.quiz.findUnique({ where: { id: d.id } });
      expect(row).toMatchObject({ status: 'DRAFT', publishedVersion: 0 });
    });

    it('that names another god waits flagged for the admins, and is refused where nobody reads it', async () => {
      const d = await newDraft(author, { doc: docWith('من هو زيوس؟') });
      expectCoded(
        await as(author).post(`/studio/quizzes/${d.id}/publish`, {
          visibility: 'private',
        }),
        400,
        'CONTENT_POLICY',
      );
      const res = await as(author).post(`/studio/quizzes/${d.id}/publish`);
      expect(res.status).toBe(201);
      expect(res.body.status).toBe('REVIEW');
      // The pre-review runs with the AI off and must keep what the rules found.
      const row = await until(
        () => t.prisma.quiz.findUnique({ where: { id: d.id } }),
        (q) => !!(q?.reviewNotes as Json | null)?.reviewedAt,
      );
      const notes = row!.reviewNotes as Json;
      expect(notes.verdict).toBe('flag');
      expect(notes.policy.violations).toEqual([
        expect.objectContaining({
          rule: 'religion',
          code: 'other_god',
          itemId: 'i1',
          term: 'زيوس',
        }),
      ]);
      expect(notes.policy.checkedAt).toEqual(expect.any(String));
    });

    it('gets its ayahs vowelled at publish, in what players read and in the next draft', async () => {
      const d = await newDraft(author, { doc: docWith(AYAH) });
      const res = await as(author).post(`/studio/quizzes/${d.id}/publish`);
      expect(res.status).toBe(201);

      const played = await as(author).get(`/quizzes/${d.id}`);
      expect(played.status).toBe(200);
      const shown = played.body.doc.items[0].prompt.text as string;
      expect(hasTashkil(shown)).toBe(true);
      expect(stripMarks(shown)).toBe(AYAH);

      const draft = await as(author).get(`/studio/quizzes/${d.id}`);
      expect(draft.body.doc.items[0].prompt.text).toBe(shown);
      expect(draft.body.policy).toEqual({
        violations: [],
        notes: [],
        ayahs: [],
      });
      const row = await t.prisma.quiz.findUnique({ where: { id: d.id } });
      expect((row!.reviewNotes as Json).policy).toMatchObject({
        violations: [],
        notes: [],
      });
    });
  });

  describe('what the AI writes', () => {
    it('is not asked for a topic the rules refuse, and takes no quota for it', async () => {
      const creator = await signUp(t);
      const d = await newDraft(creator);
      t.ai.respondWith(() => classicDoc());
      const before = t.ai.calls.length;
      const res = await as(creator).post(`/studio/quizzes/${d.id}/ai-draft`, {
        topic: 'آلهة الإغريق',
      });
      expectCoded(res, 400, 'CONTENT_POLICY');
      expect(res.body.errors[0]).toMatchObject({
        rule: 'religion',
        code: 'other_god',
        path: 'topic',
      });
      expect(t.ai.calls.length).toBe(before);
      const day = new Date().toISOString().slice(0, 10);
      expect(
        await t.redis.client.get(`quota:ai-draft:${creator.id}:${day}`),
      ).toBeNull();
    });

    it('comes back as a draft with its ayahs vowelled and the findings beside it', async () => {
      const creator = await signUp(t);
      const d = await newDraft(creator);
      t.ai.respondWith(() =>
        docWith(AYAH, 'في أي مدينة تقع كاتدرائية نوتردام؟'),
      );
      const res = await as(creator).post(`/studio/quizzes/${d.id}/ai-draft`, {
        topic: 'معلومات عامة',
      });
      expect(res.status).toBe(201);
      const text = res.body.doc.items[0].prompt.text as string;
      expect(hasTashkil(text)).toBe(true);
      expect(stripMarks(text)).toBe(AYAH);
      expect(res.body.policy).toMatchObject({
        violations: [],
        notes: [expect.objectContaining({ code: 'other_religion' })],
        ayahs: [],
      });
      const read = await as(creator).get(`/studio/quizzes/${d.id}`);
      expect(read.body.doc.items[0].prompt.text).toBe(text);
    });

    it('never reaches a player in a pack: one more try, then the pack is built without it', async () => {
      const admin = await asAdmin(t);
      const restore = await setFlags(t, admin, { ai_packs: true });
      try {
        const owner = await signUp(t);
        const sports = (await taxonomy(t)).category('sports').id;
        // A shelf quiz left by an interrupted run would fill the pack and skip generation.
        await t.prisma.quiz.updateMany({
          where: { author: { username: 'lamma_ai' }, status: 'UNLISTED' },
          data: { status: 'REMOVED', removedAt: new Date() },
        });
        const drafts: string[] = [];
        t.ai.respondWith((opts: GenerateOptions) => {
          if (opts.system === THEME_SYSTEM) {
            const id = /id=(\S+) \|/.exec(opts.user)?.[1];
            return { candidateId: id, title: 'باقة القواعد' };
          }
          if (opts.system === DRAFT_SYSTEM) {
            drafts.push(opts.user);
            return {
              version: 1,
              format: 'MULTIPLE_CHOICE',
              settings: { defaultInput: 'mcq', allowedInputs: ['mcq'] },
              items: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({
                id: `i${n}`,
                prompt: {
                  kind: 'text',
                  text:
                    n === 3
                      ? 'في أي مدينة تقع كاتدرائية نوتردام؟'
                      : `سؤال قواعد ${n} رقم ${drafts.length}؟`,
                },
                input: {
                  kind: 'mcq',
                  options: [1, 2, 3, 4].map((o) => ({
                    id: `i${n}o${o}`,
                    text: `خيار ${n}-${o}`,
                  })),
                  correctOptionId: `i${n}o1`,
                },
                explanation: `شرح ${n}`,
              })),
            };
          }
          if (opts.system === VERIFY_SYSTEM)
            return { verdict: 'pass', issues: [] };
          return {};
        });
        const created = await as(owner).post('/packs/ai', {
          lang: 'ar-EG',
          categoryId: sports,
        });
        expect(created.status).toBe(201);
        expect(created.body.status).toBe('PENDING');
        const pack = (
          await until(
            () => as(owner).get(`/packs/ai/${created.body.id}`),
            (r) => r.body?.status !== 'PENDING',
            20_000,
            250,
          )
        ).body as Json;
        expect(pack.status).toBe('READY');
        expect(drafts).toHaveLength(2);
        expect(drafts[0]).not.toContain('thrown away');
        expect(drafts[1]).toContain('thrown away');
        expect(pack.degradedReason).toMatch(/^invalid: .*كاتدرائية/);
        expect(
          pack.items.filter((i: Json) => i.source === 'GENERATED'),
        ).toEqual([]);
        expect(
          await t.prisma.quiz.count({
            where: {
              author: { username: 'lamma_ai' },
              reviewNotes: { path: ['packId'], equals: pack.id },
            },
          }),
        ).toBe(0);
      } finally {
        await restore();
      }
    });
  });

  describe('Palestine only', () => {
    it('keeps one country code for the land, on sign-up and on the profile', async () => {
      const player = await signUp(t, { country: 'IL' });
      const me = await as(player).get('/auth/me');
      expect(me.body.country).toBe('PS');
      const patched = await as(player).patch('/auth/me', { country: 'il' });
      expect(patched.status).toBe(200);
      expect(patched.body.country).toBe('PS');
      const row = await t.prisma.user.findUnique({ where: { id: player.id } });
      expect(row!.country).toBe('PS');
    });

    it('draws Palestine on the maps of its region and the land under no other name', async () => {
      for (const slug of ['world', 'arab-world']) {
        const res = await as(author).get(`/maps/${slug}`);
        expect(res.status).toBe(200);
        expect(res.body.regions.PS).toEqual({
          nameAr: 'فلسطين',
          nameEn: 'Palestine',
        });
        expect(Object.keys(res.body.regions)).not.toContain('IL');
      }
    });

    it('lets no map quiz carry the region', async () => {
      const doc = {
        ...classicDoc(),
        regions: [{ id: 'IL', label: 'x' }],
      } as unknown as QuizDocument;
      const d = await newDraft(author, { doc });
      const read = await as(author).get(`/studio/quizzes/${d.id}`);
      expect(read.body.policy.violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            rule: 'palestine',
            code: 'israel_region',
            path: 'regions[0].id',
          }),
        ]),
      );
    });
  });
});
