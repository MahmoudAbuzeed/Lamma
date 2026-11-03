import { randomUUID } from 'crypto';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, resolve } from 'path';
import type { Job } from 'bullmq';
import { RedisService } from '../../src/redis/redis.service';
import { QueueService } from '../../src/queue/queue.service';
import { QUEUES } from '../../src/queue/queue.constants';
import { ShowdownService } from '../../src/showdown/showdown.service';
import { makeFlags, makePrisma, makeRealtime } from '../kit/mocks';
import { makeEngine, mcqDoc } from '../kit/engine';

const config = {
  get: (k: string, fallback?: unknown) => process.env[k] ?? fallback,
};
const SRC = resolve(__dirname, '../../src');

let redis: RedisService;
let queues: QueueService;

beforeAll(() => {
  redis = new RedisService(config as any);
  queues = new QueueService(redis, config as any);
});

afterAll(async () => {
  for (const name of [QUEUES.MATCH_PHASE, QUEUES.RECAP, QUEUES.SHOWDOWN])
    await queues
      .queue(name)
      .obliterate({ force: true })
      .catch(() => undefined);
  await queues.onModuleDestroy();
  await redis.onModuleDestroy();
});

describe('QueueService with real BullMQ', () => {
  it('runs a delayed job no earlier than its delay', async () => {
    const jobId = `probe-${randomUUID()}`;
    let worker: ReturnType<QueueService['worker']> = null;
    const fired = new Promise<{ job: Job; at: number }>((done) => {
      worker = queues.worker(QUEUES.MATCH_PHASE, async (job) => {
        if (job.id === jobId) done({ job, at: Date.now() });
      });
    });
    const t0 = Date.now();
    await queues.add(
      QUEUES.MATCH_PHASE,
      'probe',
      { hello: 'world' },
      { delay: 600, jobId, removeOnComplete: true, attempts: 1 },
    );
    const { job, at } = await fired;
    await worker!.close();
    expect(job.name).toBe('probe');
    expect(job.data).toEqual({ hello: 'world' });
    expect(at - t0).toBeGreaterThanOrEqual(550);
    expect(at - t0).toBeLessThan(10_000);
  });

  it('BullMQ refuses a custom job id containing ":"', async () => {
    await expect(
      queues.add(QUEUES.MATCH_PHASE, 'probe', {}, { jobId: 'match:abc' }),
    ).rejects.toThrow('Custom Id cannot contain :');
  });

  it('the api role produces jobs but registers no workers', () => {
    const api = new QueueService(redis, { get: () => 'api' } as any);
    expect(api.runsWorkers).toBe(false);
    expect(api.worker(QUEUES.MATCH_PHASE, () => Promise.resolve())).toBeNull();
  });
});

/** Every template literal or string passed as a BullMQ jobId in src/ (static part only). */
function jobIdLiterals(): Array<{ file: string; literal: string }> {
  const out: Array<{ file: string; literal: string }> = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.ts') && !p.endsWith('.spec.ts')) {
        const text = readFileSync(p, 'utf8');
        const file = relative(SRC, p);
        for (const m of text.matchAll(/jobId:\s*(`[^`]*`|'[^']*')/g))
          out.push({ file, literal: m[1] });
        // MatchEngine.schedule(..., jobId) takes the id as its last argument.
        for (const m of text.matchAll(/this\.schedule\(([\s\S]*?)\);/g)) {
          const lits = m[1].match(/`[^`]*`|'[^']*'/g) ?? [];
          if (lits.length) out.push({ file, literal: lits[lits.length - 1] });
        }
      }
    }
  };
  walk(SRC);
  return out;
}

describe('job ids never contain ":"', () => {
  it('in any jobId builder in src/', () => {
    const found = jobIdLiterals();
    const files = new Set(found.map((f) => f.file));
    expect([...files]).toEqual(
      expect.arrayContaining([
        'match/match.engine.ts',
        'showdown/showdown.service.ts',
      ]),
    );
    // advance, bot, hostcheck, rematch, recap
    expect(
      found.filter((f) => f.file === 'match/match.engine.ts').length,
    ).toBeGreaterThanOrEqual(5);
    for (const { file, literal } of found) {
      const staticPart = literal.replace(/\$\{[^}]*\}/g, '');
      expect({ file, literal, ok: !staticPart.includes(':') }).toEqual({
        file,
        literal,
        ok: true,
      });
    }
  });

  it('for every job the match engine schedules, accepted by real BullMQ', async () => {
    const k = makeEngine({ redis: redis as any });
    const added: Array<{ queue: string; name: string; jobId: string }> = [];
    k.queue.add.mockImplementation((async (
      name: any,
      jobName: string,
      data: unknown,
      opts: any,
    ) => {
      const job = await queues.add(name, jobName, data, opts);
      added.push({ queue: name, name: jobName, jobId: job.id! });
      return job;
    }) as any);
    k.ai.isAvailable.mockReturnValue(true);
    const matchId = randomUUID();
    const botId = randomUUID();
    const host = randomUUID();
    const roomId = randomUUID();
    k.rooms.assertHost.mockResolvedValue({ id: roomId, settings: {} });
    k.prisma.quiz.findUnique.mockResolvedValue({
      id: randomUUID(),
      status: 'LAB',
      format: 'MULTIPLE_CHOICE',
      lang: 'en',
      publishedVersion: 1,
      authorId: host,
      title: 'Q',
    });
    k.prisma.quizVersion.findUnique.mockResolvedValue({ doc: mcqDoc(2) });
    k.prisma.roomMember.findMany.mockResolvedValue([
      { userId: host, user: { id: host, name: 'H', avatarUrl: null } },
    ]);
    await redis.client.sadd(`room:${roomId}:connected`, host);
    k.prisma.match.create.mockResolvedValue({ id: matchId });
    k.prisma.user.findUnique.mockResolvedValue({ id: botId });
    k.prisma.room.findUnique.mockResolvedValue({
      status: 'OPEN',
      settings: { autoRematch: true },
    });

    await k.engine.start(host, roomId, {
      quizId: 'q',
      modeId: 'classic',
      botCount: 1,
    });
    const seq = async () => (await k.state.meta(matchId))!.phaseSeq;
    await k.engine.advance(matchId, await seq()); // ROUND_INTRO
    await k.engine.advance(matchId, await seq()); // QUESTION + bot job
    await k.engine.onDisconnect(matchId, host); // PAUSED + hostcheck
    await k.engine.onReconnect(matchId, host); // ROUND_INTRO
    await redis.client.hset(
      k.state.key(matchId),
      'phase',
      'REVEAL',
      'itemIdx',
      '1',
    );
    await k.engine.advance(matchId, await seq()); // PODIUM + rematch + recap

    const names = added.map((a) => a.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'advance',
        'bot',
        'hostcheck',
        'rematch',
        'recap',
      ]),
    );
    for (const a of added) {
      expect(a.jobId).not.toContain(':');
      const job = await queues.queue(a.queue as any).getJob(a.jobId);
      expect(job?.name).toBe(a.name);
    }
    expect(added.find((a) => a.name === 'bot')!.jobId).toBe(
      `${matchId}-bot-${botId}-0`,
    );
    expect(added.find((a) => a.name === 'rematch')!.jobId).toBe(
      `rematch-${matchId}`,
    );
    expect(added.find((a) => a.name === 'recap')!.jobId).toBe(
      `recap-${matchId}`,
    );
    await k.state.destroy(matchId);
  });
});

describe('showdown matchmaking on real Redis', () => {
  function showdown() {
    const prisma = makePrisma();
    let n = 0;
    prisma.room.create.mockImplementation(() =>
      Promise.resolve({ id: `room-${++n}`, code: `SD${n}` }),
    );
    prisma.user.findMany.mockResolvedValue([]);
    prisma.$queryRaw.mockResolvedValue([{ id: 'quiz-x' }]);
    const realtime = makeRealtime();
    realtime.isOnline.mockResolvedValue(true);
    const engine = {
      start: jest.fn((_h: string, room: string) =>
        Promise.resolve({ matchId: `m-${room}` }),
      ),
    };
    const jobs: Array<{ jobId: string; data: any }> = [];
    const q = {
      worker: jest.fn(() => null),
      add: jest.fn(async (name: any, jobName: string, data: any, opts: any) => {
        const job = await queues.add(name, jobName, data, opts);
        jobs.push({ jobId: job.id!, data });
        return job;
      }),
    };
    const svc = new ShowdownService(
      prisma as any,
      redis,
      makeFlags() as any,
      q as any,
      realtime as any,
      { markConnected: jest.fn() } as any,
      engine as any,
    );
    return { svc, engine, jobs };
  }

  it('pairs exactly one of two racers with the waiting player; the other stays queued', async () => {
    const lang = 'en';
    const key = `showdown:q:${lang}:any`;
    await redis.client.del(key);
    const { svc, engine, jobs } = showdown();
    const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
    await svc.enqueue(a, { lang });
    const results = await Promise.all([
      svc.enqueue(b, { lang }),
      svc.enqueue(c, { lang }),
    ]);
    expect(results.filter((r) => r.matched)).toHaveLength(1);
    expect(engine.start).toHaveBeenCalledTimes(1);
    const queued = await redis.client.zrange(key, 0, -1);
    expect(queued).toHaveLength(1);
    expect([b, c]).toContain(queued[0]);
    for (const j of jobs)
      expect(j.jobId).toMatch(/^showdown-bot-[0-9a-f-]+-\d+$/);
    const loserJob = jobs.find((j) => j.data.userId === queued[0]);
    expect(loserJob).toBeDefined();
    await redis.client.del(key);
  });

  it('two simultaneous players pair with each other', async () => {
    const lang = 'ar';
    const key = `showdown:q:${lang}:any`;
    await redis.client.del(key);
    const { svc, engine } = showdown();
    const [x, y] = [randomUUID(), randomUUID()];
    const results = await Promise.all([
      svc.enqueue(x, { lang }),
      svc.enqueue(y, { lang }),
    ]);
    expect(results.filter((r) => r.matched)).toHaveLength(1);
    expect(engine.start).toHaveBeenCalledTimes(1);
    expect(await redis.client.zcard(key)).toBe(0);
  });
});
