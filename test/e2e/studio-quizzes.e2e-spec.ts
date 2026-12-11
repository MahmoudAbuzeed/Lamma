import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, guest, setFlags, signUp } from '../kit/actors';
import {
  classicDoc,
  correctPayload,
  expectCoded,
  fixtureDoc,
  leaksOf,
  quizDocumentErrors,
} from '../kit/quiz-studio';
import type { QuizDocument } from '../../src/quiz/quiz-document';
import { approveQuiz } from '../kit/content';

export const COVERS = [
  'GET /studio/quizzes',
  'POST /studio/quizzes',
  'GET /studio/quizzes/{id}',
  'PUT /studio/quizzes/{id}/draft',
  'POST /studio/quizzes/{id}/publish',
  'DELETE /studio/quizzes/{id}',
  'GET /studio/quizzes/{id}/collaborators',
  'POST /studio/quizzes/{id}/collaborators',
  'DELETE /studio/quizzes/{id}/collaborators/{userId}',
  'GET /studio/quizzes/{id}/versions',
  'GET /studio/quizzes/{id}/versions/{n}',
  'POST /studio/quizzes/{id}/versions/{n}/restore',
  'GET /studio/quizzes/{id}/analytics',
  'POST /studio/quizzes/{id}/ai-draft',
];

type Json = Record<string, any>;
const UNKNOWN_UUID = '00000000-0000-4000-8000-000000000000';
let seq = 0;
const pid = () => `${process.pid}-${Date.now()}-${++seq}`;

async function waitFor<T>(
  fn: () => Promise<T>,
  ok: (v: T) => boolean,
  timeoutMs = 10_000,
): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (ok(v) || Date.now() > until) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe('studio quizzes (e2e)', () => {
  let t: TestApp;
  let author: Actor;
  let other: Actor;

  const as = (who: Actor | object) => client(t, who);
  const newDraft = async (
    who: Actor,
    body: Record<string, unknown> = {},
  ): Promise<Json> => {
    const res = await as(who).post('/studio/quizzes', {
      title: 'Studio e2e',
      format: 'CLASSIC',
      lang: 'ar-EG',
      ...body,
    });
    if (res.status !== 201)
      throw new Error(`create ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  /** Published and, unless `inReview`, approved by an admin (LAB). */
  const published = async (
    who: Actor,
    doc: QuizDocument = classicDoc(),
    { inReview = false } = {},
  ) => {
    const d = await newDraft(who, { doc, format: doc.format });
    const res = await as(who).post(`/studio/quizzes/${d.id}/publish`);
    if (res.status !== 201)
      throw new Error(`publish ${res.status} ${JSON.stringify(res.body)}`);
    if (inReview) return res.body as Json;
    await approveQuiz(t, d.id);
    return { ...res.body, status: 'LAB' } as Json;
  };

  beforeAll(async () => {
    t = await createTestApp();
    author = await signUp(t);
    other = await signUp(t);
  });
  afterAll(() => t.close());
  beforeEach(() => resetThrottles(t));
  afterEach(() => t.ai.respondWith(null));

  describe('POST /studio/quizzes', () => {
    it('creates an empty draft for the format', async () => {
      const res = await as(author).post('/studio/quizzes', {
        title: 'Empty sortable',
        format: 'SORTABLE',
        tags: ['a', 'b'],
        difficulty: 'HARD',
      });
      expect(res.status).toBe(201);
      expect(res.body).toEqual(
        expect.objectContaining({
          id: expect.any(String),
          title: 'Empty sortable',
          format: 'SORTABLE',
          lang: 'ar-EG',
          status: 'DRAFT',
          difficulty: 'HARD',
          tags: ['a', 'b'],
          publishedVersion: 0,
          itemCount: 0,
          draftVersion: 1,
          author: expect.objectContaining({ id: author.id }),
        }),
      );
      expect(res.body.doc).toEqual({
        version: 1,
        format: 'SORTABLE',
        settings: {
          defaultInput: 'drag_bucket',
          allowedInputs: ['drag_bucket'],
        },
        items: [],
      });
    });

    it('accepts an initial document and keeps it even with semantic problems', async () => {
      const doc = classicDoc();
      const ok = await newDraft(author, { doc });
      expect(ok.itemCount).toBe(3);
      expect(quizDocumentErrors(ok.doc)).toEqual([]);
      const dup = classicDoc();
      dup.items[1].id = dup.items[0].id;
      const kept = await newDraft(author, { doc: dup });
      const draft = await as(author).get(`/studio/quizzes/${kept.id}`);
      expect(draft.body.problems.length).toBeGreaterThan(0);
    });

    it('rejects a schema-invalid or mismatched document', async () => {
      expectCoded(
        await as(author).post('/studio/quizzes', {
          title: 'Bad doc',
          format: 'CLASSIC',
          doc: { version: 1 },
        }),
        400,
        'INVALID_DOCUMENT',
      );
      const res = await as(author).post('/studio/quizzes', {
        title: 'Wrong format',
        format: 'GRID',
        doc: classicDoc(),
      });
      expectCoded(res, 400, 'INVALID_DOCUMENT');
      expect(res.body.details).toEqual([
        'Document format does not match the quiz',
      ]);
    });

    it('validates the body and needs a token', async () => {
      expectCoded(
        await as(author).post('/studio/quizzes', {
          title: 'x',
          format: 'CLASSIC',
        }),
        400,
        'VALIDATION',
      );
      expectCoded(
        await as(author).post('/studio/quizzes', {
          title: 'Fine title',
          format: 'NOPE',
        }),
        400,
        'VALIDATION',
      );
      expectCoded(
        await as(author).post('/studio/quizzes', {
          title: 'Fine title',
          format: 'CLASSIC',
          nope: 1,
        }),
        400,
        'VALIDATION',
      );
      expectCoded(
        await as({}).post('/studio/quizzes', {
          title: 'Fine title',
          format: 'CLASSIC',
        }),
        401,
        'UNAUTHORIZED',
      );
    });

    it('is refused while the studio flag is off', async () => {
      const admin = await asAdmin(t);
      const restore = await setFlags(t, admin, { studio: false });
      try {
        expectCoded(
          await as(author).post('/studio/quizzes', {
            title: 'Flag off',
            format: 'CLASSIC',
          }),
          403,
          'STUDIO_OFF',
        );
      } finally {
        await restore();
      }
      expect(
        (
          await as(author).post('/studio/quizzes', {
            title: 'Flag back on',
            format: 'CLASSIC',
          })
        ).status,
      ).toBe(201);
    });
  });

  describe('drafts: GET, PUT, GET list', () => {
    it('GET returns the full draft with answers and validation problems', async () => {
      const d = await newDraft(author);
      const res = await as(author).get(`/studio/quizzes/${d.id}`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        id: d.id,
        draftVersion: 1,
        doc: { format: 'CLASSIC', items: [] },
      });
      expect(Array.isArray(res.body.problems)).toBe(true);
    });

    it('PUT saves the document and metadata, keeping answers in the draft', async () => {
      const d = await newDraft(author);
      const doc = fixtureDoc('classic-1');
      const cats = (await as({}).get('/categories')).body as Json[];
      const geo = cats.find((c) => c.slug === 'geography')!;
      const res = await as(author).put(`/studio/quizzes/${d.id}/draft`, {
        doc,
        tags: ['studio-test'],
        title: 'Renamed draft',
        description: 'desc',
        categoryId: geo.id,
        difficulty: 'EASY',
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        title: 'Renamed draft',
        description: 'desc',
        tags: ['studio-test'],
        categoryId: geo.id,
        difficulty: 'EASY',
        itemCount: doc.items.length,
        problems: [],
      });
      expect(res.body.doc.items[0].answer.canonical).toBe(
        doc.items[0].answer!.canonical,
      );
      const titleOnly = await as(author).put(`/studio/quizzes/${d.id}/draft`, {
        title: 'Only the title',
      });
      expect(titleOnly.body.doc.items).toHaveLength(doc.items.length);
      const lang = await as(author).put(`/studio/quizzes/${d.id}/draft`, {
        lang: 'en',
      });
      expect(lang.body.lang).toBe('en');
      expectCoded(
        await as(author).put(`/studio/quizzes/${d.id}/draft`, { lang: 'fr' }),
        400,
        'VALIDATION',
      );
    });

    it('PUT rejects bad documents and unknown fields', async () => {
      const d = await newDraft(author);
      expectCoded(
        await as(author).put(`/studio/quizzes/${d.id}/draft`, {
          doc: { items: 'no' },
        }),
        400,
        'INVALID_DOCUMENT',
      );
      expectCoded(
        await as(author).put(`/studio/quizzes/${d.id}/draft`, {
          doc: fixtureDoc('mcq-1'),
        }),
        400,
        'INVALID_DOCUMENT',
      );
      expectCoded(
        await as(author).put(`/studio/quizzes/${d.id}/draft`, { nope: 1 }),
        400,
        'VALIDATION',
      );
      expectCoded(
        await as(author).put(`/studio/quizzes/${d.id}/draft`, {
          categoryId: 'not-a-uuid',
        }),
        400,
        'VALIDATION',
      );
    });

    it('drafts belong to their author: 403 for others, 404 for unknown, 401 without a token', async () => {
      const d = await newDraft(author);
      expectCoded(
        await as(other).get(`/studio/quizzes/${d.id}`),
        403,
        'QUIZ_ACCESS_DENIED',
      );
      expectCoded(
        await as(other).put(`/studio/quizzes/${d.id}/draft`, {
          title: 'Mine now',
        }),
        403,
        'QUIZ_ACCESS_DENIED',
      );
      expectCoded(
        await as(author).get(`/studio/quizzes/${UNKNOWN_UUID}`),
        404,
        'QUIZ_NOT_FOUND',
      );
      expectCoded(
        await as(author).put(`/studio/quizzes/${UNKNOWN_UUID}/draft`, {
          title: 'Nobody home',
        }),
        404,
        'QUIZ_NOT_FOUND',
      );
      expectCoded(
        await as({}).get(`/studio/quizzes/${d.id}`),
        401,
        'UNAUTHORIZED',
      );
      expectCoded(
        await as({}).put(`/studio/quizzes/${d.id}/draft`, { title: 'Anon' }),
        401,
        'UNAUTHORIZED',
      );
    });

    it('GET /studio/quizzes lists own and co-authored quizzes, newest first', async () => {
      const me = await signUp(t);
      const a = await newDraft(me, { title: 'First of mine' });
      const b = await newDraft(me, { title: 'Second of mine' });
      const shared = await newDraft(other, { title: 'Shared with me' });
      await as(other).post(`/studio/quizzes/${shared.id}/collaborators`, {
        userId: me.id,
      });
      await newDraft(other, { title: 'Not shared' });
      const res = await as(me).get('/studio/quizzes');
      expect(res.status).toBe(200);
      expect(res.body.map((q: Json) => q.id).sort()).toEqual(
        [a.id, b.id, shared.id].sort(),
      );
      expect(res.body[0].author).toEqual(
        expect.objectContaining({ id: expect.any(String) }),
      );
      const hit = await as(me).get('/studio/quizzes?q=shared%20WITH');
      expect(hit.body.map((q: Json) => q.id)).toEqual([shared.id]);
      expect((await as(me).get('/studio/quizzes?q=zzz-nothing')).body).toEqual(
        [],
      );
      expectCoded(await as({}).get('/studio/quizzes'), 401, 'UNAUTHORIZED');
    });
  });

  describe('POST /studio/quizzes/{id}/publish', () => {
    it('studio round trip: draft → save → publish → public read → play → remove', async () => {
      const src = fixtureDoc('classic-1');
      src.items[0].explanation = `The answer is ${src.items[0].answer!.canonical}`;
      const draft = await newDraft(author, {
        title: 'Studio round-trip',
        difficulty: 'EASY',
      });
      const saved = await as(author).put(`/studio/quizzes/${draft.id}/draft`, {
        doc: src,
        tags: ['studio-test'],
      });
      expect(saved.body.problems).toEqual([]);
      const pub = await as(author).post(`/studio/quizzes/${draft.id}/publish`);
      expect(pub.status).toBe(201);
      expect(pub.body).toMatchObject({
        status: 'REVIEW',
        publishedVersion: 1,
        itemCount: src.items.length,
        estimatedSeconds: 120,
      });
      expect(leaksOf(pub.body.doc)).toEqual([]);
      // Waiting for the admins: nobody else can open it yet.
      expectCoded(
        await as(other).get(`/quizzes/${draft.id}`),
        404,
        'QUIZ_NOT_FOUND',
      );
      await approveQuiz(t, draft.id);
      const read = await as(other).get(`/quizzes/${draft.id}`);
      expect(read.status).toBe(200);
      expect(leaksOf(read.body.doc)).toEqual([]);
      const playRes = await as(other).post(`/quizzes/${draft.id}/plays`, {
        version: pub.body.publishedVersion,
        modeId: 'classic',
        answers: src.items.map((i) => ({
          itemId: i.id,
          payload: correctPayload(i, src),
          latencyMs: 900,
        })),
        durationMs: 9000,
      });
      expect(playRes.body.correct).toBe(src.items.length);
      // The explanation stays out of the readable document and comes with the result.
      expect(read.body.doc.items[0]).not.toHaveProperty('explanation');
      const perItem = playRes.body.perItem as Json[];
      expect(perItem.find((p) => p.itemId === src.items[0].id)).toMatchObject({
        explanation: src.items[0].explanation,
      });
      expect(
        perItem.find((p) => p.itemId === src.items[1].id)!.explanation,
      ).toBeNull();
      const check = await as(other).post(`/quizzes/${draft.id}/check`, {
        version: pub.body.publishedVersion,
        itemId: src.items[0].id,
        payload: { text: 'nope' },
      });
      expect(check.body.explanation).toBe(src.items[0].explanation);
      const mine = await as(author).get('/studio/quizzes');
      expect(mine.body.some((q: Json) => q.id === draft.id)).toBe(true);
      const del = await as(author).delete(`/studio/quizzes/${draft.id}`);
      expect(del.body).toEqual({ removed: true });
      expectCoded(
        await as(author).get(`/quizzes/${draft.id}`),
        404,
        'QUIZ_NOT_FOUND',
      );
    });

    it('a re-publish keeps the curation status and moves the version on', async () => {
      const first = await published(author);
      await t.prisma.quiz.update({
        where: { id: first.id },
        data: { status: 'CURATOR_PICK' },
      });
      await as(author).put(`/studio/quizzes/${first.id}/draft`, {
        doc: classicDoc(4),
      });
      const again = await as(author).post(
        `/studio/quizzes/${first.id}/publish`,
      );
      expect(again.body).toMatchObject({
        status: 'CURATOR_PICK',
        publishedVersion: 2,
        itemCount: 4,
      });
    });

    it('refuses a draft that is empty or semantically broken', async () => {
      const empty = await newDraft(author);
      expectCoded(
        await as(author).post(`/studio/quizzes/${empty.id}/publish`),
        400,
        'INVALID_DOCUMENT',
      );
      const dup = classicDoc();
      dup.items[1].id = dup.items[0].id;
      const broken = await newDraft(author, { doc: dup });
      const res = await as(author).post(`/studio/quizzes/${broken.id}/publish`);
      expectCoded(res, 400, 'INVALID_DOCUMENT');
      expect(res.body.errors.length).toBeGreaterThan(0);
    });

    it('refuses a draft with only extra items: nothing would be scored', async () => {
      const doc = classicDoc();
      for (const item of doc.items) item.extra = true;
      const d = await newDraft(author, { doc });
      expectCoded(
        await as(author).post(`/studio/quizzes/${d.id}/publish`),
        400,
        'QUIZ_HAS_NO_ITEMS',
      );
    });

    it('with the AI on, the pre-review leaves notes and an admin lists the quiz', async () => {
      t.ai.respondWith(() => ({ verdict: 'pass', issues: [], summary: 'ok' }));
      const reviewedDoc = classicDoc();
      for (const i of reviewedDoc.items)
        i.prompt.text = `${i.prompt.text} ${pid()}`;
      const pub = await published(await signUp(t), reviewedDoc, {
        inReview: true,
      });
      expect(pub.status).toBe('REVIEW');
      const row = await waitFor(
        () =>
          t.prisma.quiz.findUniqueOrThrow({
            where: { id: pub.id },
            select: { status: true, reviewNotes: true, contentHash: true },
          }),
        (q) => !!(q.reviewNotes as Json | null)?.reviewedAt,
      );
      expect(row.status).toBe('REVIEW');
      expect(row.contentHash).toMatch(/^[0-9a-f]{64}$/);
      expect((row.reviewNotes as Json).ai.verdict).toBe('pass');
      expect((row.reviewNotes as Json).verdict).toBe('pass');
      expect((row.reviewNotes as Json).duplicateOf).toBeUndefined();

      const admin = await asAdmin(t);
      const queuedIds = new Set<string>();
      let cursor: string | null = null;
      do {
        const queue = await as(admin).get(
          `/admin/review-queue${cursor ? `?cursor=${cursor}` : ''}`,
        );
        expect(queue.status).toBe(200);
        for (const q of queue.body.items) queuedIds.add(q.id);
        cursor = queue.body.nextCursor;
      } while (cursor && !queuedIds.has(pub.id));
      expect(queuedIds.has(pub.id)).toBe(true);
      const item = await as(admin).get(`/admin/review-queue/${pub.id}`);
      expect(item.status).toBe(200);
      expect(item.body.doc.items[0].answer.canonical).toBe(
        reviewedDoc.items[0].answer!.canonical,
      );
      await approveQuiz(t, pub.id);
      expect((await as(other).get(`/quizzes/${pub.id}`)).status).toBe(200);
    });

    it('a pre-review flags a duplicate of a live quiz even when the AI passes it', async () => {
      t.ai.respondWith(() => ({ verdict: 'pass', issues: [] }));
      const doc = classicDoc();
      for (const i of doc.items) i.prompt.text = `${i.prompt.text} ${pid()}`;
      const original = await published(await signUp(t), doc);
      const pub = await published(await signUp(t), doc, {
        inReview: true,
      });
      const row = await waitFor(
        () =>
          t.prisma.quiz.findUniqueOrThrow({
            where: { id: pub.id },
            select: { status: true, reviewNotes: true },
          }),
        (q) => !!(q.reviewNotes as Json | null)?.reviewedAt,
      );
      expect(row.status).toBe('REVIEW');
      expect((row.reviewNotes as Json).verdict).toBe('flag');
      expect((row.reviewNotes as Json).duplicateOf.id).toBe(original.id);
    });

    it('a flagged pre-review keeps the quiz in REVIEW with notes', async () => {
      t.ai.respondWith(() => ({
        verdict: 'flag',
        issues: [{ itemId: 'i1', kind: 'factual', note: 'wrong' }],
      }));
      const pub = await published(await signUp(t), classicDoc(5), {
        inReview: true,
      });
      const row = await waitFor(
        () =>
          t.prisma.quiz.findUniqueOrThrow({
            where: { id: pub.id },
            select: { status: true, reviewNotes: true },
          }),
        (q) => !!(q.reviewNotes as Json | null)?.reviewedAt,
      );
      expect(row.status).toBe('REVIEW');
      expect((row.reviewNotes as Json).ai.issues).toHaveLength(1);
    });

    it('guests cannot publish', async () => {
      const g = await guest(t);
      const d = await newDraft(g, { doc: classicDoc() });
      expectCoded(
        await as(g).post(`/studio/quizzes/${d.id}/publish`),
        403,
        'GUEST_RESTRICTED',
      );
    });

    it('a new creator gets five first publishes a month', async () => {
      const creator = await signUp(t);
      const monthStart = new Date();
      monthStart.setUTCDate(1);
      monthStart.setUTCHours(1, 0, 0, 0);
      for (let i = 0; i < 5; i++)
        await t.prisma.quiz.create({
          data: {
            authorId: creator.id,
            title: `Quota ${i}`,
            format: 'CLASSIC',
            status: 'LAB',
            publishedVersion: 1,
            draftVersion: 2,
            publishedAt: monthStart,
          },
        });
      const d = await newDraft(creator, { doc: classicDoc() });
      const res = await as(creator).post(`/studio/quizzes/${d.id}/publish`);
      expectCoded(res, 403, 'PUBLISH_QUOTA');
      expect(res.body.params).toEqual({ limit: 5 });
    });

    it('403 for a stranger, 404 for an unknown quiz, 401 without a token', async () => {
      const d = await newDraft(author, { doc: classicDoc() });
      expectCoded(
        await as(other).post(`/studio/quizzes/${d.id}/publish`),
        403,
        'QUIZ_ACCESS_DENIED',
      );
      expectCoded(
        await as(author).post(`/studio/quizzes/${UNKNOWN_UUID}/publish`),
        404,
        'QUIZ_NOT_FOUND',
      );
      expectCoded(
        await as({}).post(`/studio/quizzes/${d.id}/publish`),
        401,
        'UNAUTHORIZED',
      );
    });
  });

  describe('DELETE /studio/quizzes/{id}', () => {
    it('removes the quiz from the studio list and public reads', async () => {
      const pub = await published(author);
      const res = await as(author).delete(`/studio/quizzes/${pub.id}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ removed: true });
      const mine = await as(author).get('/studio/quizzes');
      expect(mine.body.some((q: Json) => q.id === pub.id)).toBe(false);
      expectCoded(
        await as(other).get(`/quizzes/${pub.id}`),
        404,
        'QUIZ_NOT_FOUND',
      );
      expectCoded(
        await as(author).delete(`/studio/quizzes/${pub.id}`),
        404,
        'QUIZ_NOT_FOUND',
      );
    });

    it('only the author may delete', async () => {
      const d = await newDraft(author);
      await as(author).post(`/studio/quizzes/${d.id}/collaborators`, {
        userId: other.id,
      });
      expectCoded(
        await as(other).delete(`/studio/quizzes/${d.id}`),
        403,
        'NOT_QUIZ_AUTHOR',
      );
      const stranger = await signUp(t);
      expectCoded(
        await as(stranger).delete(`/studio/quizzes/${d.id}`),
        403,
        'QUIZ_ACCESS_DENIED',
      );
      expectCoded(
        await as(author).delete(`/studio/quizzes/${UNKNOWN_UUID}`),
        404,
        'QUIZ_NOT_FOUND',
      );
      expectCoded(
        await as({}).delete(`/studio/quizzes/${d.id}`),
        401,
        'UNAUTHORIZED',
      );
    });
  });

  describe('collaborators', () => {
    it('a collaborator gains and loses draft access', async () => {
      const doc = fixtureDoc('classic-1');
      doc.items[0].answer = { canonical: 'القاهرة', aliases: ['Cairo'] };
      const d = await newDraft(author, { title: 'Helpers quiz' });
      await as(author).put(`/studio/quizzes/${d.id}/draft`, {
        doc,
        tags: ['smoke-helpers'],
      });
      const before = await as(other).get(`/studio/quizzes/${d.id}`);
      expect(before.status).toBe(403);
      const added = await as(author).post(
        `/studio/quizzes/${d.id}/collaborators`,
        { userId: other.id, role: 'EDITOR' },
      );
      expect(added.status).toBe(201);
      expect(added.body).toEqual([
        expect.objectContaining({
          id: other.id,
          role: 'EDITOR',
          name: other.name,
          since: expect.any(String),
        }),
      ]);
      const after = await as(other).get(`/studio/quizzes/${d.id}`);
      expect(after.status).toBe(200);
      const listed = await as(other).get(
        `/studio/quizzes/${d.id}/collaborators`,
      );
      expect(listed.body.map((c: Json) => c.id)).toEqual([other.id]);

      expectCoded(
        await as(author).post(`/studio/quizzes/${d.id}/collaborators`, {
          userId: author.id,
        }),
        400,
        'COLLABORATOR_IS_AUTHOR',
      );
      expectCoded(
        await as(other).post(`/studio/quizzes/${d.id}/collaborators`, {
          username: 'nobody',
        }),
        403,
        'NOT_QUIZ_AUTHOR',
      );

      const removed = await as(author).delete(
        `/studio/quizzes/${d.id}/collaborators/${other.id}`,
      );
      expect(removed.body).toEqual({ removed: true });
      expectCoded(
        await as(other).get(`/studio/quizzes/${d.id}`),
        403,
        'QUIZ_ACCESS_DENIED',
      );
    });

    it('add needs a reference to a real, non-guest user and a valid body', async () => {
      const d = await newDraft(author);
      const c = as(author);
      expectCoded(
        await c.post(`/studio/quizzes/${d.id}/collaborators`, {}),
        400,
        'COLLABORATOR_REF_REQUIRED',
      );
      expectCoded(
        await c.post(`/studio/quizzes/${d.id}/collaborators`, {
          username: 'no_such_user',
        }),
        404,
        'USER_NOT_FOUND',
      );
      const g = await guest(t);
      expectCoded(
        await c.post(`/studio/quizzes/${d.id}/collaborators`, { userId: g.id }),
        404,
        'USER_NOT_FOUND',
      );
      for (const bad of [
        { userId: 'nope' },
        { userId: other.id, role: 'OWNER' },
        { userId: other.id, nope: 1 },
      ])
        expectCoded(
          await c.post(`/studio/quizzes/${d.id}/collaborators`, bad),
          400,
          'VALIDATION',
        );
      expectCoded(
        await as(author).post(`/studio/quizzes/${UNKNOWN_UUID}/collaborators`, {
          userId: other.id,
        }),
        404,
        'QUIZ_NOT_FOUND',
      );
      expectCoded(
        await as({}).post(`/studio/quizzes/${d.id}/collaborators`, {
          userId: other.id,
        }),
        401,
        'UNAUTHORIZED',
      );
    });

    it('a collaborator may leave but not remove someone else', async () => {
      const d = await newDraft(author);
      const third = await signUp(t);
      await as(author).post(`/studio/quizzes/${d.id}/collaborators`, {
        userId: other.id,
      });
      await as(author).post(`/studio/quizzes/${d.id}/collaborators`, {
        userId: third.id,
        role: 'EDITOR',
      });
      expectCoded(
        await as(other).delete(
          `/studio/quizzes/${d.id}/collaborators/${third.id}`,
        ),
        403,
        'NOT_QUIZ_AUTHOR',
      );
      expect(
        (
          await as(other).delete(
            `/studio/quizzes/${d.id}/collaborators/${other.id}`,
          )
        ).body,
      ).toEqual({ removed: true });
      const left = await as(author).get(
        `/studio/quizzes/${d.id}/collaborators`,
      );
      expect(left.body.map((c: Json) => c.id)).toEqual([third.id]);
    });

    it('listing and removing are limited to editors of the quiz', async () => {
      const d = await newDraft(author);
      const stranger = await signUp(t);
      expectCoded(
        await as(stranger).get(`/studio/quizzes/${d.id}/collaborators`),
        403,
        'QUIZ_ACCESS_DENIED',
      );
      expectCoded(
        await as(stranger).delete(
          `/studio/quizzes/${d.id}/collaborators/${stranger.id}`,
        ),
        403,
        'QUIZ_ACCESS_DENIED',
      );
      expectCoded(
        await as(author).get(`/studio/quizzes/${UNKNOWN_UUID}/collaborators`),
        404,
        'QUIZ_NOT_FOUND',
      );
      expectCoded(
        await as(author).delete(
          `/studio/quizzes/${UNKNOWN_UUID}/collaborators/${other.id}`,
        ),
        404,
        'QUIZ_NOT_FOUND',
      );
      expectCoded(
        await as({}).get(`/studio/quizzes/${d.id}/collaborators`),
        401,
        'UNAUTHORIZED',
      );
      expectCoded(
        await as({}).delete(
          `/studio/quizzes/${d.id}/collaborators/${other.id}`,
        ),
        401,
        'UNAUTHORIZED',
      );
    });
  });

  describe('versions', () => {
    let owner: Actor;
    let quizId: string;
    let doc: QuizDocument;

    beforeAll(async () => {
      owner = await signUp(t);
      doc = fixtureDoc('classic-1');
      doc.items[0].answer = { canonical: 'القاهرة', aliases: ['Cairo'] };
      const pub = await published(owner, doc);
      quizId = pub.id;
      await as(owner).put(`/studio/quizzes/${quizId}/draft`, {
        title: 'Helpers v2 draft',
        doc: classicDoc(2),
      });
    });

    it('history lists the live version and the draft', async () => {
      const res = await as(owner).get(`/studio/quizzes/${quizId}/versions`);
      expect(res.status).toBe(200);
      expect(
        res.body.map((v: Json) => [v.version, v.isLive, v.isDraft]),
      ).toEqual([
        [2, false, true],
        [1, true, false],
      ]);
      expect(res.body[1]).toEqual(
        expect.objectContaining({
          itemCount: doc.items.length,
          publishedAt: expect.any(String),
          createdAt: expect.any(String),
        }),
      );
    });

    it('a version returns its document', async () => {
      const one = await as(owner).get(`/studio/quizzes/${quizId}/versions/1`);
      expect(one.status).toBe(200);
      expect(one.body.doc.items).toHaveLength(doc.items.length);
      expect(one.body.answerKeys.items.i1.length).toBeGreaterThan(0);
    });

    it('restore copies the version into the draft', async () => {
      const restored = await as(owner).post(
        `/studio/quizzes/${quizId}/versions/1/restore`,
      );
      expect(restored.status).toBe(201);
      expect(restored.body.draftVersion).toBe(2);
      expect(restored.body.doc.items[0].answer.canonical).toBe('القاهرة');
      expect(restored.body.doc.items).toHaveLength(doc.items.length);
      const v2 = await as(owner).get(`/studio/quizzes/${quizId}/versions/2`);
      expect(v2.body.changelog).toBe('Restored from v1');
      const same = await as(owner).post(
        `/studio/quizzes/${quizId}/versions/2/restore`,
      );
      expect(same.body.draftVersion).toBe(2);
    });

    it('404 for unknown versions and quizzes, 400 for a non-numeric version', async () => {
      for (const path of [
        `/studio/quizzes/${quizId}/versions/9`,
        `/studio/quizzes/${UNKNOWN_UUID}/versions/1`,
        `/studio/quizzes/${UNKNOWN_UUID}/versions`,
      ]) {
        const res = await as(owner).get(path);
        expect(res.status).toBe(404);
      }
      expectCoded(
        await as(owner).get(`/studio/quizzes/${quizId}/versions/9`),
        404,
        'QUIZ_VERSION_NOT_FOUND',
      );
      expectCoded(
        await as(owner).post(`/studio/quizzes/${quizId}/versions/9/restore`),
        404,
        'QUIZ_VERSION_NOT_FOUND',
      );
      expect(
        (await as(owner).get(`/studio/quizzes/${quizId}/versions/abc`)).status,
      ).toBe(400);
      expect(
        (await as(owner).post(`/studio/quizzes/${quizId}/versions/abc/restore`))
          .status,
      ).toBe(400);
    });

    it('403 for strangers and 401 without a token', async () => {
      for (const [m, path] of [
        ['get', `/studio/quizzes/${quizId}/versions`],
        ['get', `/studio/quizzes/${quizId}/versions/1`],
        ['post', `/studio/quizzes/${quizId}/versions/1/restore`],
      ] as const) {
        expectCoded(await as(other)[m](path), 403, 'QUIZ_ACCESS_DENIED');
        expectCoded(await as({})[m](path), 401, 'UNAUTHORIZED');
      }
    });
  });

  describe('GET /studio/quizzes/{id}/analytics', () => {
    let owner: Actor;
    let quizId: string;
    let doc: QuizDocument;

    beforeAll(async () => {
      owner = await signUp(t);
      doc = fixtureDoc('classic-1');
      doc.items[0].answer = { canonical: 'القاهرة', aliases: ['Cairo'] };
      quizId = (await published(owner, doc)).id;
      const live = await as(other).get(`/quizzes/${quizId}`);
      const correct = doc.items.map((i) => ({
        itemId: i.id,
        payload: { text: i.answer!.canonical },
        latencyMs: 1200,
      }));
      const r1 = await as(other).post(`/quizzes/${quizId}/plays`, {
        version: live.body.publishedVersion,
        modeId: 'classic',
        durationMs: 20000,
        answers: correct,
      });
      expect(r1.status).toBe(201);
      const r2 = await as(other).post(`/quizzes/${quizId}/plays`, {
        version: live.body.publishedVersion,
        modeId: 'classic',
        durationMs: 25000,
        answers: correct.map((a, i) =>
          i === 0 ? { ...a, payload: { text: 'xx' } } : a,
        ),
      });
      expect(r2.status).toBe(201);
    });

    it('counts plays, per-item correct rate, popular wrong answers and a daily series', async () => {
      const an = await as(owner).get(
        `/studio/quizzes/${quizId}/analytics?days=7`,
      );
      expect(an.status).toBe(200);
      expect(an.body).toMatchObject({
        quizId,
        days: 7,
        locked: null,
        completion: 100,
        gaveUpRate: 0,
        lifetime: { plays: 2, finishes: 2, ratingCount: 0, rating: null },
        window: { plays: 2, avgDurationMs: 22500, byContext: { SOLO: 2 } },
      });
      const i1 = (an.body.items as Json[]).find(
        (x) => x.itemId === doc.items[0].id,
      );
      expect(i1).toMatchObject({ shown: 2, correctRate: 50 });
      expect(i1!.popularWrong[0]).toEqual({ text: 'xx', count: 1 });
      expect(an.body.series.length).toBeGreaterThanOrEqual(1);
      expect(an.body.series[0].plays).toBeGreaterThanOrEqual(2);
    });

    it('analytics are creator-only', async () => {
      expectCoded(
        await as(other).get(`/studio/quizzes/${quizId}/analytics`),
        403,
        'QUIZ_ACCESS_DENIED',
      );
      expectCoded(
        await as(owner).get(`/studio/quizzes/${UNKNOWN_UUID}/analytics`),
        404,
        'QUIZ_NOT_FOUND',
      );
      expectCoded(
        await as({}).get(`/studio/quizzes/${quizId}/analytics`),
        401,
        'UNAUTHORIZED',
      );
    });

    it('validates the window', async () => {
      for (const q of ['days=0', 'days=91', 'nope=1'])
        expectCoded(
          await as(owner).get(`/studio/quizzes/${quizId}/analytics?${q}`),
          400,
          'VALIDATION',
        );
    });

    it('with subscriptions on, per-item detail is a paid capability', async () => {
      const admin = await asAdmin(t);
      const restore = await setFlags(t, admin, { subscription: true });
      try {
        const res = await as(owner).get(`/studio/quizzes/${quizId}/analytics`);
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({
          items: null,
          locked: 'creatorAnalytics',
          window: { plays: 2 },
        });
      } finally {
        await restore();
      }
    });
  });

  describe('POST /studio/quizzes/{id}/ai-draft', () => {
    const reply = (n = 3) => ({
      version: 1,
      format: 'CLASSIC',
      settings: { defaultInput: 'typed', allowedInputs: ['typed'] },
      items: classicDoc(n).items.map(({ id: _id, ...rest }) => rest),
    });

    it('answers 503 without the AI and does not spend the daily quota', async () => {
      const creator = await signUp(t);
      const d = await newDraft(creator);
      for (let i = 0; i < 4; i++) {
        await resetThrottles(t);
        expectCoded(
          await as(creator).post(`/studio/quizzes/${d.id}/ai-draft`, {
            topic: 'أفلام عادل إمام',
          }),
          503,
          'AI_UNAVAILABLE',
        );
      }
      const day = new Date().toISOString().slice(0, 10);
      expect(
        Number(
          (await t.redis.client.get(`quota:ai-draft:${creator.id}:${day}`)) ??
            0,
        ),
      ).toBe(0);
      t.ai.respondWith(() => reply());
      await resetThrottles(t);
      const ok = await as(creator).post(`/studio/quizzes/${d.id}/ai-draft`, {
        topic: 'x',
      });
      expect(ok.status).toBe(201);
    });

    it('writes a coerced draft and names an untitled quiz after the topic', async () => {
      const creator = await signUp(t);
      const d = await newDraft(creator, { title: 'Untitled' });
      t.ai.respondWith(() => reply(4));
      const res = await as(creator).post(`/studio/quizzes/${d.id}/ai-draft`, {
        topic: 'Capitals',
        count: 4,
        inputKinds: ['typed', 'mcq'],
      });
      expect(res.status).toBe(201);
      expect(res.body.doc.items.map((i: Json) => i.id)).toEqual([
        'i1',
        'i2',
        'i3',
        'i4',
      ]);
      expect(quizDocumentErrors(res.body.doc)).toEqual([]);
      expect(res.body.problems).toEqual([]);
      expect(res.body.usage).toEqual(
        expect.objectContaining({ inputTokens: expect.any(Number) }),
      );
      const prompt = t.ai.calls[t.ai.calls.length - 1].user;
      expect(prompt).toContain('Topic: Capitals');
      expect(prompt).toContain('Allowed inputs: typed, mcq');
      const draft = await as(creator).get(`/studio/quizzes/${d.id}`);
      expect(draft.body).toMatchObject({
        title: 'Capitals',
        isAiGenerated: true,
      });
      expect(draft.body.doc.items).toHaveLength(4);
    });

    it('a default input outside the allowed inputs is coerced into them', async () => {
      const creator = await signUp(t);
      const d = await newDraft(creator);
      t.ai.respondWith(() => ({
        ...reply(3),
        settings: { defaultInput: 'mcq', allowedInputs: ['typed'] },
      }));
      const res = await as(creator).post(`/studio/quizzes/${d.id}/ai-draft`, {
        topic: 'Capitals',
        count: 3,
      });
      expect(res.status).toBe(201);
      expect(res.body.doc.settings).toMatchObject({
        defaultInput: 'typed',
        allowedInputs: ['typed'],
      });
      expect(res.body.problems).toEqual([]);
      const draft = await as(creator).get(`/studio/quizzes/${d.id}`);
      expect(draft.body.doc.settings.defaultInput).toBe('typed');
    });

    it('a reply that is not a document is refused', async () => {
      const creator = await signUp(t);
      const d = await newDraft(creator);
      t.ai.respondWith(() => ({ items: [{ nonsense: true }] }));
      expectCoded(
        await as(creator).post(`/studio/quizzes/${d.id}/ai-draft`, {
          topic: 'Broken',
        }),
        400,
        'AI_DRAFT_INVALID',
      );
    });

    it('is author-only and 404s for unknown quizzes', async () => {
      const d = await newDraft(author);
      t.ai.respondWith(() => reply());
      expectCoded(
        await as(other).post(`/studio/quizzes/${d.id}/ai-draft`, {
          topic: 'x',
        }),
        403,
        'QUIZ_ACCESS_DENIED',
      );
      await resetThrottles(t);
      expectCoded(
        await as(author).post(`/studio/quizzes/${UNKNOWN_UUID}/ai-draft`, {
          topic: 'x',
        }),
        404,
        'QUIZ_NOT_FOUND',
      );
    });

    it('guests and spent daily quotas are refused', async () => {
      t.ai.respondWith(() => reply());
      const g = await guest(t);
      const gd = await newDraft(g);
      expectCoded(
        await as(g).post(`/studio/quizzes/${gd.id}/ai-draft`, { topic: 'x' }),
        403,
        'GUEST_RESTRICTED',
      );
      const creator = await signUp(t);
      const d = await newDraft(creator);
      const day = new Date().toISOString().slice(0, 10);
      await t.redis.client.set(
        `quota:ai-draft:${creator.id}:${day}`,
        '1000000',
      );
      const res = await as(creator).post(`/studio/quizzes/${d.id}/ai-draft`, {
        topic: 'x',
      });
      expectCoded(res, 403, 'AI_DRAFT_QUOTA');
      expect(
        await t.redis.client.get(`quota:ai-draft:${creator.id}:${day}`),
      ).toBe('1000000');
    });

    it('is refused while the ai_drafts flag is off', async () => {
      const d = await newDraft(author);
      t.ai.respondWith(() => reply());
      const admin = await asAdmin(t);
      const restore = await setFlags(t, admin, { ai_drafts: false });
      try {
        expectCoded(
          await as(author).post(`/studio/quizzes/${d.id}/ai-draft`, {
            topic: 'x',
          }),
          403,
          'AI_DRAFTS_OFF',
        );
      } finally {
        await restore();
      }
    });

    it('validates the body and needs a token', async () => {
      const d = await newDraft(author);
      for (const bad of [
        {},
        { topic: 'x', nope: 1 },
        { topic: 'x', count: 2 },
        { topic: 'x', inputKinds: ['drag_order'] },
      ]) {
        await resetThrottles(t);
        expectCoded(
          await as(author).post(`/studio/quizzes/${d.id}/ai-draft`, bad),
          400,
          'VALIDATION',
        );
      }
      expectCoded(
        await as({}).post(`/studio/quizzes/${d.id}/ai-draft`, { topic: 'x' }),
        401,
        'UNAUTHORIZED',
      );
    });
  });
});
