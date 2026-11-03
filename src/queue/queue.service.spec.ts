import { QueueService } from './queue.service';
import { QUEUES } from './queue.constants';
import { makeConfig } from '../../test/kit/mocks';

const mockQueues: Array<{
  name: string;
  opts: any;
  add: jest.Mock;
  close: jest.Mock;
}> = [];
const mockWorkers: Array<{
  name: string;
  opts: any;
  on: jest.Mock;
  close: jest.Mock;
  handlers: Record<string, (...a: any[]) => void>;
}> = [];
jest.mock('bullmq', () => ({
  Queue: jest.fn().mockImplementation((name: string, opts: unknown) => {
    const q = {
      name,
      opts,
      add: jest.fn((n: string, d: unknown, o: unknown) =>
        Promise.resolve({ name: n, data: d, opts: o }),
      ),
      close: jest.fn().mockResolvedValue(undefined),
    };
    mockQueues.push(q);
    return q;
  }),
  Worker: jest
    .fn()
    .mockImplementation((name: string, _p: unknown, opts: unknown) => {
      const handlers: Record<string, (...a: any[]) => void> = {};
      const w = {
        name,
        opts,
        handlers,
        on: jest.fn((ev: string, fn: (...a: any[]) => void) => {
          handlers[ev] = fn;
          return w;
        }),
        close: jest.fn().mockRejectedValue(new Error('already closed')),
      };
      mockWorkers.push(w);
      return w;
    }),
}));

const redis = {
  bullConnection: jest.fn(() => ({ host: 'h', port: 1, db: 3 })),
};
const make = (role?: string) =>
  new QueueService(
    redis as never,
    makeConfig(role ? { ROLE: role } : {}) as never,
  );

describe('QueueService', () => {
  beforeEach(() => {
    mockQueues.length = 0;
    mockWorkers.length = 0;
  });

  it.each([
    [undefined, true],
    ['all', true],
    ['worker', true],
    ['api', false],
  ])('ROLE=%s runs workers: %s', (role, runs) => {
    expect(make(role).runsWorkers).toBe(runs);
  });

  it('never starts a worker in the api role', () => {
    const svc = make('api');
    expect(svc.worker(QUEUES.MEDIA, jest.fn())).toBeNull();
    expect(mockWorkers).toHaveLength(0);
  });

  it('starts workers with concurrency 4 unless overridden', () => {
    const svc = make('worker');
    const processor = jest.fn();
    svc.worker(QUEUES.MEDIA, processor);
    svc.worker(QUEUES.PUSH, processor, { concurrency: 2 });
    expect(mockWorkers.map((w) => [w.name, w.opts.concurrency])).toEqual([
      [QUEUES.MEDIA, 4],
      [QUEUES.PUSH, 2],
    ]);
    expect(mockWorkers[0].opts.connection).toEqual({
      host: 'h',
      port: 1,
      db: 3,
    });
    expect(Object.keys(mockWorkers[0].handlers).sort()).toEqual([
      'error',
      'failed',
    ]);
    expect(() =>
      mockWorkers[0].handlers.failed(undefined, new Error('x')),
    ).not.toThrow();
  });

  it('creates each queue once with retrying defaults, in every role', async () => {
    const svc = make('api');
    await svc.add(QUEUES.MEDIA, 'process', { a: 1 }, { jobId: 'media-1' });
    await svc.add(QUEUES.MEDIA, 'process', { a: 2 });
    expect(mockQueues).toHaveLength(1);
    expect(mockQueues[0].opts.defaultJobOptions).toEqual({
      removeOnComplete: 500,
      removeOnFail: 1000,
      attempts: 3,
      backoff: { type: 'exponential', delay: 2_000 },
    });
    expect(mockQueues[0].add).toHaveBeenCalledWith(
      'process',
      { a: 1 },
      { jobId: 'media-1' },
    );
    expect(svc.queue(QUEUES.MEDIA)).toBe(mockQueues[0]);
    svc.queue(QUEUES.PUSH);
    expect(mockQueues).toHaveLength(2);
  });

  it('closes every queue and worker on shutdown even when one fails', async () => {
    const svc = make();
    svc.worker(QUEUES.MEDIA, jest.fn());
    svc.queue(QUEUES.MEDIA);
    await expect(svc.onModuleDestroy()).resolves.toBeUndefined();
    expect(mockWorkers[0].close).toHaveBeenCalled();
    expect(mockQueues[0].close).toHaveBeenCalled();
  });

  it('queue names contain no colon (BullMQ job keys)', () => {
    for (const name of Object.values(QUEUES)) expect(name).not.toContain(':');
  });
});
