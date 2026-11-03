import { randomInt } from 'crypto';
import { CRON_LOCK, PrismaService } from '../../src/prisma/prisma.service';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

/** Resolves once `fn` has entered, so the lock is known to be held. */
function holder(release: Promise<void>) {
  const entered = deferred();
  const fn = jest.fn(async () => {
    entered.resolve();
    await release;
  });
  return { fn, entered: entered.promise };
}

describe('PrismaService.withAdvisoryLock (real Postgres)', () => {
  // Two clients with separate pools stand in for two horizontally scaled tasks.
  const a = new PrismaService();
  const b = new PrismaService();
  const NS = CRON_LOCK.NAMESPACE;
  let key: number;

  beforeAll(async () => {
    await Promise.all([a.$connect(), b.$connect()]);
  });
  afterAll(async () => {
    await Promise.all([a.$disconnect(), b.$disconnect()]);
  });
  beforeEach(() => {
    key = 10_000 + randomInt(1_000_000);
  });

  it('skips a second concurrent holder of the same lock', async () => {
    const release = deferred();
    const first = holder(release.promise);
    const running = a.withAdvisoryLock(NS, key, first.fn);
    await first.entered;

    const second = jest.fn().mockResolvedValue(undefined);
    await expect(b.withAdvisoryLock(NS, key, second)).resolves.toBe(false);
    expect(second).not.toHaveBeenCalled();

    release.resolve();
    await expect(running).resolves.toBe(true);
    expect(first.fn).toHaveBeenCalledTimes(1);
  });

  it('skips a second holder on the same instance too', async () => {
    const release = deferred();
    const first = holder(release.promise);
    const running = a.withAdvisoryLock(NS, key, first.fn);
    await first.entered;
    const second = jest.fn();
    await expect(a.withAdvisoryLock(NS, key, second)).resolves.toBe(false);
    expect(second).not.toHaveBeenCalled();
    release.resolve();
    await running;
  });

  it('releases the lock when the transaction ends', async () => {
    await expect(a.withAdvisoryLock(NS, key, async () => {})).resolves.toBe(
      true,
    );
    const fn = jest.fn().mockResolvedValue(undefined);
    await expect(b.withAdvisoryLock(NS, key, fn)).resolves.toBe(true);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('releases the lock when fn throws', async () => {
    await expect(
      a.withAdvisoryLock(NS, key, () => Promise.reject(new Error('boom'))),
    ).rejects.toThrow('boom');
    await expect(b.withAdvisoryLock(NS, key, async () => {})).resolves.toBe(
      true,
    );
  });

  it('does not block a different job or namespace', async () => {
    const release = deferred();
    const first = holder(release.promise);
    const running = a.withAdvisoryLock(NS, key, first.fn);
    await first.entered;
    await expect(b.withAdvisoryLock(NS, key + 1, async () => {})).resolves.toBe(
      true,
    );
    await expect(b.withAdvisoryLock(NS + 1, key, async () => {})).resolves.toBe(
      true,
    );
    release.resolve();
    await running;
  });

  it('lets exactly one of many concurrent contenders run', async () => {
    const release = deferred();
    let ran = 0;
    const fn = async () => {
      ran += 1;
      await release.promise;
    };
    const contenders = [a, b, a, b, a, b].map((p) =>
      p.withAdvisoryLock(NS, key, fn),
    );
    const settled = Promise.all(contenders);
    // Losers return immediately; release the winner once they have.
    await new Promise((r) => setTimeout(r, 200));
    release.resolve();
    const results = await settled;
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(ran).toBe(1);
  });
});
