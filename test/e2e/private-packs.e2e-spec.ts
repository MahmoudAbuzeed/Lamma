import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, client, signUp } from '../kit/actors';
import { GameClient } from '../kit/socket';
import { fastPhases, openRoom, quiesce } from '../kit/live';
import { classicDoc } from '../kit/quiz-studio';
import { approveQuiz } from '../kit/content';

export const COVERS = ['POST /studio/quizzes/{id}/visibility'];

type Json = Record<string, any>;

describe('private packs (e2e)', () => {
  let t: TestApp;
  let maker: Actor;
  let friend: Actor;
  let stranger: Actor;
  let restorePhases: () => void;
  const sockets: GameClient[] = [];

  const as = (who: Actor) => client(t, who);
  const title = () => `Private pack ${process.pid}-${Date.now()}`;

  /** A CLASSIC pack published with the given visibility, as the app's pack editor does. */
  async function pack(visibility?: 'private' | 'public'): Promise<Json> {
    const doc = classicDoc(5);
    const draft = await as(maker).post('/studio/quizzes', {
      title: title(),
      format: 'CLASSIC',
      lang: 'ar-EG',
      doc,
    });
    expect(draft.status).toBe(201);
    const res = await as(maker).post(
      `/studio/quizzes/${draft.body.id}/publish`,
      visibility ? { visibility } : {},
    );
    expect(res.status).toBe(201);
    return res.body as Json;
  }

  beforeAll(async () => {
    t = await createTestApp();
    restorePhases = fastPhases();
    [maker, friend, stranger] = await Promise.all([
      signUp(t),
      signUp(t),
      signUp(t),
    ]);
  });
  beforeEach(() => resetThrottles(t));
  afterAll(async () => {
    await quiesce(t, sockets);
    restorePhases();
    await t.close();
  });

  it('a private publish is the maker’s alone: never listed, closed to others', async () => {
    const quiz = await pack('private');
    expect(quiz.status).toBe('PRIVATE');
    expect(quiz.publishedAt).toBeNull();

    expect((await as(maker).get(`/quizzes/${quiz.id}`)).status).toBe(200);
    const closed = await as(stranger).get(`/quizzes/${quiz.id}`);
    expect(closed.status).toBe(404);
    expect(closed.body.code).toBe('QUIZ_NOT_FOUND');

    const listed = await as(stranger).get(
      `/quizzes?authorId=${maker.user.id}&limit=50`,
    );
    expect(listed.body.items.map((q: Json) => q.id)).not.toContain(quiz.id);
    const found = await as(stranger).get(
      `/search?q=${encodeURIComponent(quiz.title)}`,
    );
    expect(found.body.items.map((q: Json) => q.id)).not.toContain(quiz.id);

    const mine = await as(maker).get('/studio/quizzes');
    expect(mine.body.find((q: Json) => q.id === quiz.id)?.status).toBe(
      'PRIVATE',
    );
  });

  it('plays in rooms its maker is in, and nowhere else', async () => {
    const quiz = await pack('private');

    const own = await openRoom(t, maker, [friend]);
    sockets.push(...own.clients);
    const started = await as(maker).post(`/rooms/${own.roomId}/start`, {
      quizId: quiz.id,
      modeId: 'classic',
    });
    expect(started.status).toBe(201);

    // Another host, with the maker in the room: a rematch after a handover.
    const handedOver = await openRoom(t, friend, [maker]);
    sockets.push(...handedOver.clients);
    const again = await as(friend).post(`/rooms/${handedOver.roomId}/start`, {
      quizId: quiz.id,
      modeId: 'classic',
    });
    expect(again.status).toBe(201);

    const elsewhere = await openRoom(t, stranger, [friend]);
    sockets.push(...elsewhere.clients);
    const refused = await as(stranger).post(
      `/rooms/${elsewhere.roomId}/start`,
      { quizId: quiz.id, modeId: 'classic' },
    );
    expect(refused.status).toBe(404);
    expect(refused.body.code).toBe('QUIZ_NOT_FOUND');
  });

  it('goes public once an admin approves it, and back to private from LAB', async () => {
    const quiz = await pack('private');
    const pub = await as(maker).post(`/studio/quizzes/${quiz.id}/visibility`, {
      visibility: 'public',
    });
    expect(pub.status).toBe(201);
    expect(pub.body.status).toBe('REVIEW');
    expect(pub.body.publishedAt).not.toBeNull();
    expect((await as(stranger).get(`/quizzes/${quiz.id}`)).status).toBe(404);
    const waiting = await as(stranger).get(
      '/quizzes?source=community&limit=50',
    );
    expect(waiting.body.items.map((q: Json) => q.id)).not.toContain(quiz.id);

    await approveQuiz(t, quiz.id);
    expect((await as(stranger).get(`/quizzes/${quiz.id}`)).status).toBe(200);
    const listed = await as(stranger).get(
      '/quizzes?source=community&sort=new&limit=50',
    );
    const card = listed.body.items.find((q: Json) => q.id === quiz.id);
    expect(card).toMatchObject({ plays: 0, author: { id: maker.id } });
    // Lamma's own catalogue is never among the players' packs.
    expect(
      listed.body.items.some((q: Json) => q.author.username === 'lamma'),
    ).toBe(false);

    const priv = await as(maker).post(`/studio/quizzes/${quiz.id}/visibility`, {
      visibility: 'private',
    });
    expect(priv.status).toBe(201);
    expect(priv.body.status).toBe('PRIVATE');
  });

  it('only the maker changes it, and only for a published quiz', async () => {
    const quiz = await pack('private');
    const other = await as(stranger).post(
      `/studio/quizzes/${quiz.id}/visibility`,
      { visibility: 'public' },
    );
    expect(other.status).toBe(403);

    const draft = await as(maker).post('/studio/quizzes', {
      title: title(),
      format: 'CLASSIC',
      lang: 'ar-EG',
    });
    const unpublished = await as(maker).post(
      `/studio/quizzes/${draft.body.id}/visibility`,
      { visibility: 'private' },
    );
    expect(unpublished.status).toBe(400);
    expect(unpublished.body.code).toBe('NOTHING_TO_PUBLISH');

    const bad = await as(maker).post(`/studio/quizzes/${quiz.id}/visibility`, {
      visibility: 'secret',
    });
    expect(bad.status).toBe(400);
  });
});
