import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, setFlags, signUp } from '../kit/actors';
import { expectCode, publishQuiz } from '../kit/content';
import { JsonSchemaService } from '../../src/common/schema/json-schema.service';
import { UNLISTED_MODE_SLUGS } from '../../src/mode/mode-rules';

export const COVERS = [
  'GET /modes',
  'GET /game/modes',
  'GET /modes/mine',
  'GET /modes/{ref}',
  'POST /modes',
  'PATCH /modes/{id}',
  'POST /modes/{id}/publish',
  'DELETE /modes/{id}',
];

const UNKNOWN = '00000000-0000-4000-8000-000000000000';
const schema = new JsonSchemaService();

const MODE_KEYS = [
  'id',
  'slug',
  'name',
  'description',
  'isOfficial',
  'rules',
  'applicableFormats',
  'status',
  'plays',
  'authorId',
  'createdAt',
  'updatedAt',
];

function expectMode(m: Record<string, any>) {
  expect(Object.keys(m).sort()).toEqual([...MODE_KEYS].sort());
  expect(schema.validate('mode-rules', m.rules)).toEqual([]);
}

describe('modes (e2e)', () => {
  let t: TestApp;
  let author: Actor;
  let other: Actor;
  let admin: Actor;

  beforeAll(async () => {
    t = await createTestApp();
    [author, other, admin] = await Promise.all([
      signUp(t),
      signUp(t),
      asAdmin(t),
    ]);
  });
  afterAll(() => t.close());
  beforeEach(() => resetThrottles(t));

  const create = (who: Actor, body: Record<string, unknown>) =>
    client(t, who).post('/modes', {
      name: `Mode ${Math.random().toString(36).slice(2, 8)}`,
      rules: { timer: { kind: 'perItem', seconds: 8 } },
      applicableFormats: ['CLASSIC'],
      ...body,
    });

  describe('GET /modes', () => {
    it('lists the official modes to pick from first, all valid against the schema', async () => {
      const res = await client(t).get('/modes');
      expect(res.status).toBe(200);
      const rows = res.body as Array<Record<string, any>>;
      rows.forEach(expectMode);
      const officialSlugs = rows.filter((m) => m.isOfficial).map((m) => m.slug);
      // Aflam is listed only while its flag is on, and it is seeded off.
      expect(officialSlugs.sort()).toEqual([
        'buzzer',
        'classic',
        'party',
        'speed-run',
        'sudden-death',
        'trivia-bingo',
        'wager-party',
      ]);
      const firstUser = rows.findIndex((m) => !m.isOfficial);
      if (firstUser >= 0)
        expect(rows.slice(firstUser).every((m) => !m.isOfficial)).toBe(true);
      expect(rows.every((m) => m.status === 'PUBLISHED')).toBe(true);
    });

    it('still answers for a mode the list leaves out', async () => {
      for (const slug of UNLISTED_MODE_SLUGS) {
        const res = await client(t).get(`/modes/${slug}`);
        expect([slug, res.status]).toEqual([slug, 200]);
        expect(res.body.slug).toBe(slug);
      }
    });

    it('offers Speed Run for every format a room plays', async () => {
      for (const format of [
        'CLASSIC',
        'MULTIPLE_CHOICE',
        'SLIDESHOW',
        'PICTURE_BOX',
      ]) {
        const res = await client(t).get(`/modes?format=${format}`);
        expect([format, res.body.map((m: any) => m.slug)]).toEqual([
          format,
          expect.arrayContaining(['speed-run']),
        ]);
      }
    });

    it('GET /game/modes answers the same catalog', async () => {
      const [canonical, alias] = await Promise.all([
        client(t).get('/modes?format=CLICKABLE'),
        client(t).get('/game/modes?format=CLICKABLE'),
      ]);
      expect(alias.status).toBe(200);
      expect(alias.body).toEqual(canonical.body);
    });

    it('filters by format', async () => {
      const res = await client(t).get('/modes?format=CLICKABLE');
      expect(res.status).toBe(200);
      expect(res.body.length).toBeGreaterThan(0);
      expect(
        res.body.every((m: any) => m.applicableFormats.includes('CLICKABLE')),
      ).toBe(true);
      expect(res.body.some((m: any) => m.slug === 'trivia-bingo')).toBe(true);
      const classic = await client(t).get('/modes?format=CLASSIC');
      expect(classic.body.some((m: any) => m.slug === 'trivia-bingo')).toBe(
        false,
      );
    });

    it('400 VALIDATION for an unknown format; an empty one is ignored', async () => {
      const bad = await client(t).get('/modes?format=BOGUS');
      expect(bad.status).toBe(400);
      expect(bad.body.code).toBe('VALIDATION');
      const empty = await client(t).get('/modes?format=');
      expect(empty.status).toBe(200);
      expect(empty.body.some((m: any) => m.slug === 'trivia-bingo')).toBe(true);
    });

    it('localizes official names from Accept-Language', async () => {
      const ar = await client(t).get('/modes').set('Accept-Language', 'ar-EG');
      const en = await client(t).get('/modes').set('Accept-Language', 'en');
      const pick = (rows: any[]) => rows.find((m) => m.slug === 'classic');
      expect(pick(en.body).name).toBe('Classic');
      expect(pick(ar.body).name).toBe('كلاسيك');
    });
  });

  describe('GET /modes/{ref}', () => {
    it('finds an official mode by slug and by id', async () => {
      const bySlug = await client(t).get('/modes/classic');
      expect(bySlug.status).toBe(200);
      expectMode(bySlug.body);
      expect(bySlug.body.isOfficial).toBe(true);
      const byId = await client(t).get(`/modes/${bySlug.body.id}`);
      expect(byId.status).toBe(200);
      expect(byId.body.slug).toBe('classic');
    });

    it('404s for an unknown ref and for an unpublished mode', async () => {
      expectCode(await client(t).get('/modes/nope'), 404, 'MODE_NOT_FOUND');
      expectCode(await client(t).get(`/modes/${UNKNOWN}`), 404);
      const draft = await create(author, {});
      expectCode(
        await client(t, author).get(`/modes/${draft.body.id}`),
        404,
        'MODE_NOT_FOUND',
      );
    });
  });

  describe('POST /modes', () => {
    it('401 without a token', async () => {
      expect((await client(t).post('/modes', {})).status).toBe(401);
    });

    it('creates a DRAFT with the rules merged over the defaults', async () => {
      const res = await create(author, {
        description: 'Fast',
        rules: { timer: { kind: 'perItem', seconds: 8 }, suddenDeath: true },
      });
      expect(res.status).toBe(201);
      expectMode(res.body);
      expect(res.body).toMatchObject({
        status: 'DRAFT',
        isOfficial: false,
        authorId: author.id,
        slug: null,
        description: 'Fast',
        applicableFormats: ['CLASSIC'],
      });
      expect(res.body.rules.timer).toEqual({ kind: 'perItem', seconds: 8 });
      expect(res.body.rules.suddenDeath).toBe(true);
      expect(res.body.rules.hints).toBe('always');
    });

    it('publishes on create when asked and then lists it publicly', async () => {
      const res = await create(other, {
        rules: { bingo: { enabled: true, size: 3 } },
        applicableFormats: ['CLICKABLE'],
        publish: true,
      });
      expect(res.status).toBe(201);
      expect(res.body.status).toBe('PUBLISHED');
      expect(res.body.rules.bingo).toEqual({ enabled: true, size: 3 });
      const list = await client(t).get('/modes?format=CLICKABLE');
      expect(list.body.some((m: any) => m.id === res.body.id)).toBe(true);
      const one = await client(t).get(`/modes/${res.body.id}`);
      expect(one.status).toBe(200);
    });

    it.each([
      [{ bingo: { enabled: true } }, 'bingo applies to CLICKABLE'],
      [{ wager: { enabled: true } }, 'wager requires a per-item timer'],
      [{ timer: { kind: 'quiz', seconds: 1 } }, '/timer/seconds'],
      [{ unknownRule: true }, 'additional properties'],
    ])('rejects invalid rules %j as INVALID_MODE', async (rules, hint) => {
      const res = await create(author, { rules });
      expectCode(res, 400, 'INVALID_MODE');
      expect(JSON.stringify(res.body.errors)).toContain(hint);
    });

    it.each([
      [{ extra: 1 }],
      [{ name: 'x' }],
      [{ applicableFormats: [] }],
      [{ applicableFormats: ['NOPE'] }],
      [{ rules: 'fast' }],
    ])('400 VALIDATION for %j', async (body) => {
      expectCode(await create(author, body), 400, 'VALIDATION');
    });

    it('is refused while mode_builder is off', async () => {
      const restore = await setFlags(t, admin, { mode_builder: false });
      try {
        expectCode(await create(author, {}), 403, 'MODE_BUILDER_OFF');
      } finally {
        await restore();
      }
      expect((await create(author, {})).status).toBe(201);
    });
  });

  describe('wager modes', () => {
    it('the official wager-party mode bets from a positive floor', async () => {
      const res = await client(t).get('/modes/wager-party');
      expect(res.status).toBe(200);
      expect(res.body.rules.wager).toEqual({
        enabled: true,
        min: 100,
        max: 1000,
      });
    });

    it('a solo wager-party play scores from zero, each bet capped at the running score', async () => {
      const quiz = await publishQuiz(t, author);
      const player = await signUp(t);
      const answers = ['القاهرة', 'الرياض', 'بيروت'].map((text, i) => ({
        itemId: `i${i + 1}`,
        payload: { text },
        latencyMs: 1500,
        wager: 1000,
      }));
      const res = await client(t, player).post(`/quizzes/${quiz.id}/plays`, {
        version: 1,
        modeId: 'wager-party',
        answers,
        durationMs: 6000,
      });
      expect(res.status).toBe(201);
      expect(res.body.perItem.map((p: any) => p.points)).toEqual([
        100, 100, 200,
      ]);
      expect(res.body.score).toBe(400);
      expect(res.body.maxScore).toBe(3000);
    });

    it('an enabled wager needs a positive minimum', async () => {
      const res = await create(author, {
        rules: {
          timer: { kind: 'perItem', seconds: 10 },
          wager: { enabled: true, min: 0, max: 500 },
        },
      });
      expectCode(res, 400, 'INVALID_MODE');
      expect(res.body.errors).toEqual(['wager.min must be at least 1']);
    });
  });

  describe('mode_builder off', () => {
    it('refuses editing, publishing and removing my own mode, then allows them again', async () => {
      const me = await signUp(t);
      const draft = (await create(me, {})).body;
      const c = client(t, me);
      const restore = await setFlags(t, admin, { mode_builder: false });
      try {
        expectCode(
          await c.patch(`/modes/${draft.id}`, { name: 'Renamed' }),
          403,
          'MODE_BUILDER_OFF',
        );
        expectCode(
          await c.post(`/modes/${draft.id}/publish`),
          403,
          'MODE_BUILDER_OFF',
        );
        expectCode(
          await c.delete(`/modes/${draft.id}`),
          403,
          'MODE_BUILDER_OFF',
        );
        const stored = await t.prisma.mode.findUniqueOrThrow({
          where: { id: draft.id },
        });
        expect(stored).toMatchObject({ name: draft.name, status: 'DRAFT' });
      } finally {
        await restore();
      }
      expect(
        (await c.patch(`/modes/${draft.id}`, { name: 'Renamed' })).status,
      ).toBe(200);
      expect((await c.post(`/modes/${draft.id}/publish`)).status).toBe(201);
      expect((await c.delete(`/modes/${draft.id}`)).status).toBe(200);
    });
  });

  describe('GET /modes/mine', () => {
    it('401 without a token', async () => {
      expect((await client(t).get('/modes/mine')).status).toBe(401);
    });

    it('lists my drafts and published modes, never removed ones or other people’s', async () => {
      const me = await signUp(t);
      const a = await create(me, {});
      const b = await create(me, { publish: true });
      const gone = await create(me, {});
      await client(t, me).delete(`/modes/${gone.body.id}`);
      await create(other, {});
      const res = await client(t, me).get('/modes/mine');
      expect(res.status).toBe(200);
      res.body.forEach(expectMode);
      expect(res.body.map((m: any) => m.id).sort()).toEqual(
        [a.body.id, b.body.id].sort(),
      );
      expect(res.body[0].id).toBe(b.body.id);
    });
  });

  describe('PATCH /modes/{id}', () => {
    let id: string;
    beforeAll(async () => {
      id = (await create(author, {})).body.id;
    });

    it('401 without a token', async () => {
      expect((await client(t).patch(`/modes/${id}`, {})).status).toBe(401);
    });

    it('updates name, description, rules and formats', async () => {
      const res = await client(t, author).patch(`/modes/${id}`, {
        name: 'Renamed',
        description: 'New text',
        rules: { order: 'forced' },
        applicableFormats: ['CLASSIC', 'MAP'],
      });
      expect(res.status).toBe(200);
      expectMode(res.body);
      expect(res.body).toMatchObject({
        name: 'Renamed',
        description: 'New text',
        applicableFormats: ['CLASSIC', 'MAP'],
        status: 'DRAFT',
      });
      expect(res.body.rules.order).toBe('forced');
      expect(res.body.rules.timer.kind).toBe('quiz');
    });

    it('revalidates the stored rules against new formats', async () => {
      const bingo = await create(author, {
        rules: { bingo: { enabled: true, size: 3 } },
        applicableFormats: ['CLICKABLE'],
      });
      const res = await client(t, author).patch(`/modes/${bingo.body.id}`, {
        applicableFormats: ['CLASSIC'],
      });
      expectCode(res, 400, 'INVALID_MODE');
    });

    it('403 for another user and for an official mode', async () => {
      expectCode(
        await client(t, other).patch(`/modes/${id}`, { name: 'Mine now' }),
        403,
        'NOT_MODE_AUTHOR',
      );
      const classic = await client(t).get('/modes/classic');
      expectCode(
        await client(t, admin).patch(`/modes/${classic.body.id}`, {
          name: 'Hijack',
        }),
        403,
        'NOT_MODE_AUTHOR',
      );
    });

    it('404 for an unknown id and 400 for an unknown field', async () => {
      expectCode(
        await client(t, author).patch(`/modes/${UNKNOWN}`, { name: 'Xy' }),
        404,
        'MODE_NOT_FOUND',
      );
      expectCode(
        await client(t, author).patch(`/modes/${id}`, { status: 'PUBLISHED' }),
        400,
        'VALIDATION',
      );
    });
  });

  describe('POST /modes/{id}/publish', () => {
    it('publishes my draft so anyone can read it', async () => {
      const draft = await create(author, {});
      expect(
        (await client(t).post(`/modes/${draft.body.id}/publish`)).status,
      ).toBe(401);
      expectCode(
        await client(t, other).post(`/modes/${draft.body.id}/publish`),
        403,
        'NOT_MODE_AUTHOR',
      );
      const res = await client(t, author).post(
        `/modes/${draft.body.id}/publish`,
      );
      expect(res.status).toBe(201);
      expectMode(res.body);
      expect(res.body.status).toBe('PUBLISHED');
      expect((await client(t).get(`/modes/${draft.body.id}`)).status).toBe(200);
    });

    it('404 for an unknown id', async () => {
      expectCode(
        await client(t, author).post(`/modes/${UNKNOWN}/publish`),
        404,
        'MODE_NOT_FOUND',
      );
    });
  });

  describe('DELETE /modes/{id}', () => {
    it('removes my mode; it then disappears everywhere', async () => {
      const m = await create(author, { publish: true });
      expect((await client(t).delete(`/modes/${m.body.id}`)).status).toBe(401);
      expectCode(
        await client(t, other).delete(`/modes/${m.body.id}`),
        403,
        'NOT_MODE_AUTHOR',
      );
      const res = await client(t, author).delete(`/modes/${m.body.id}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ removed: true });
      expectCode(await client(t).get(`/modes/${m.body.id}`), 404);
      const list = await client(t).get('/modes');
      expect(list.body.some((x: any) => x.id === m.body.id)).toBe(false);
      expectCode(
        await client(t, author).delete(`/modes/${m.body.id}`),
        404,
        'MODE_NOT_FOUND',
      );
      expectCode(
        await client(t, author).patch(`/modes/${m.body.id}`, { name: 'Back' }),
        404,
      );
    });

    it('an official mode cannot be removed', async () => {
      const classic = await client(t).get('/modes/classic');
      expectCode(
        await client(t, admin).delete(`/modes/${classic.body.id}`),
        403,
        'NOT_MODE_AUTHOR',
      );
    });
  });
});
