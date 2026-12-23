/**
 * Hand mocks for unit specs (`src/**\/*.spec.ts`). Each factory returns plain
 * objects of jest.fn()s so a spec can `new Service(mock, ...)` or pass them to
 * Test.createTestingModule with useValue.
 */

type AnyFn = jest.Mock<any, any>;
export type PrismaMock = Record<string, any> & {
  $transaction: AnyFn;
  $queryRaw: AnyFn;
  $queryRawUnsafe: AnyFn;
  $executeRaw: AnyFn;
  $executeRawUnsafe: AnyFn;
};

/**
 * A Prisma client whose models are created on first access: `prisma.user.findUnique`
 * is a stable jest.fn() resolving to undefined until the spec sets it.
 * `$transaction` runs an array with Promise.all and a callback with the mock itself.
 * Seed models with `makePrisma({ user: { findUnique: jest.fn()... } })`.
 */
export function makePrisma(seed: Record<string, any> = {}): PrismaMock {
  const models = new Map<string, Record<string, AnyFn>>();
  const base: Record<string, any> = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    $executeRaw: jest.fn().mockResolvedValue(0),
    $executeRawUnsafe: jest.fn().mockResolvedValue(0),
    $connect: jest.fn(),
    $disconnect: jest.fn(),
  };
  const proxy: PrismaMock = new Proxy(base, {
    get(target, prop: string | symbol) {
      if (typeof prop === 'symbol') return undefined;
      if (prop in target) return target[prop];
      if (prop === 'then') return undefined;
      let m = models.get(prop);
      if (!m) {
        const seeded = (seed[prop] ?? {}) as Record<string, AnyFn>;
        m = new Proxy(seeded, {
          get(model, method: string | symbol) {
            if (typeof method === 'symbol') return undefined;
            if (!(method in model))
              model[method] = jest.fn().mockResolvedValue(undefined);
            return model[method];
          },
        });
        models.set(prop, m);
      }
      return m;
    },
  }) as PrismaMock;
  base.$transaction = jest.fn((arg: unknown) =>
    Array.isArray(arg)
      ? Promise.all(arg)
      : (arg as (tx: PrismaMock) => unknown)(proxy),
  );
  for (const [k, v] of Object.entries(seed)) if (k.startsWith('$')) base[k] = v;
  return proxy;
}

/** In-memory Redis subset (strings, hashes, sets, zsets, TTL ignored) with jest spies. */
export function makeRedis() {
  const kv = new Map<string, string>();
  const hashes = new Map<string, Map<string, string>>();
  const sets = new Map<string, Set<string>>();
  const zsets = new Map<string, Map<string, number>>();
  const h = (k: string) => hashes.get(k) ?? hashes.set(k, new Map()).get(k)!;
  const s = (k: string) => sets.get(k) ?? sets.set(k, new Set()).get(k)!;
  const z = (k: string) => zsets.get(k) ?? zsets.set(k, new Map()).get(k)!;
  const client: Record<string, AnyFn> = {
    get: jest.fn((k: string) => Promise.resolve(kv.get(k) ?? null)),
    getdel: jest.fn((k: string) => {
      const v = kv.get(k) ?? null;
      kv.delete(k);
      return Promise.resolve(v);
    }),
    set: jest.fn((k: string, v: string, ...args: unknown[]) => {
      if (args.includes('NX') && kv.has(k)) return Promise.resolve(null);
      kv.set(k, String(v));
      return Promise.resolve('OK');
    }),
    del: jest.fn((...keys: string[]) => {
      let n = 0;
      for (const k of keys.flat())
        n += Number(
          kv.delete(k) || hashes.delete(k) || sets.delete(k) || zsets.delete(k),
        );
      return Promise.resolve(n);
    }),
    exists: jest.fn((k: string) =>
      Promise.resolve(Number(kv.has(k) || hashes.has(k) || sets.has(k))),
    ),
    incr: jest.fn((k: string) => {
      const n = Number(kv.get(k) ?? 0) + 1;
      kv.set(k, String(n));
      return Promise.resolve(n);
    }),
    decr: jest.fn((k: string) => {
      const n = Number(kv.get(k) ?? 0) - 1;
      kv.set(k, String(n));
      return Promise.resolve(n);
    }),
    incrby: jest.fn((k: string, by: number) => {
      const n = Number(kv.get(k) ?? 0) + by;
      kv.set(k, String(n));
      return Promise.resolve(n);
    }),
    expire: jest.fn().mockResolvedValue(1),
    pexpire: jest.fn().mockResolvedValue(1),
    ttl: jest.fn().mockResolvedValue(-1),
    pttl: jest.fn().mockResolvedValue(-1),
    hget: jest.fn((k: string, f: string) =>
      Promise.resolve(h(k).get(f) ?? null),
    ),
    hset: jest.fn((k: string, ...rest: any[]) => {
      const m = h(k);
      if (rest.length === 1 && typeof rest[0] === 'object')
        for (const [f, v] of Object.entries(rest[0])) m.set(f, String(v));
      else
        for (let i = 0; i < rest.length; i += 2)
          m.set(rest[i], String(rest[i + 1]));
      return Promise.resolve(1);
    }),
    hgetall: jest.fn((k: string) => Promise.resolve(Object.fromEntries(h(k)))),
    hkeys: jest.fn((k: string) => Promise.resolve([...h(k).keys()])),
    hdel: jest.fn((k: string, ...f: string[]) =>
      Promise.resolve(f.filter((x) => h(k).delete(x)).length),
    ),
    hincrby: jest.fn((k: string, f: string, by: number) => {
      const n = Number(h(k).get(f) ?? 0) + by;
      h(k).set(f, String(n));
      return Promise.resolve(n);
    }),
    sadd: jest.fn((k: string, ...m: string[]) => {
      const before = s(k).size;
      m.flat().forEach((x) => s(k).add(x));
      return Promise.resolve(s(k).size - before);
    }),
    srem: jest.fn((k: string, ...m: string[]) =>
      Promise.resolve(m.flat().filter((x) => s(k).delete(x)).length),
    ),
    smembers: jest.fn((k: string) => Promise.resolve([...s(k)])),
    sismember: jest.fn((k: string, m: string) =>
      Promise.resolve(Number(s(k).has(m))),
    ),
    scard: jest.fn((k: string) => Promise.resolve(s(k).size)),
    zadd: jest.fn((k: string, score: number, m: string) => {
      z(k).set(m, Number(score));
      return Promise.resolve(1);
    }),
    zrem: jest.fn((k: string, m: string) =>
      Promise.resolve(Number(z(k).delete(m))),
    ),
    zscore: jest.fn((k: string, m: string) =>
      Promise.resolve(z(k).has(m) ? String(z(k).get(m)) : null),
    ),
    zrange: jest.fn((k: string) =>
      Promise.resolve(
        [...z(k).entries()].sort((a, b) => a[1] - b[1]).map(([m]) => m),
      ),
    ),
    zcard: jest.fn((k: string) => Promise.resolve(z(k).size)),
    keys: jest.fn().mockResolvedValue([]),
    eval: jest.fn().mockResolvedValue(null),
    evalsha: jest.fn().mockResolvedValue(null),
    publish: jest.fn().mockResolvedValue(0),
    quit: jest.fn().mockResolvedValue('OK'),
  };
  const multi = () => {
    const ops: Array<() => Promise<unknown>> = [];
    const chain: Record<string, any> = new Proxy(
      {},
      {
        get(_t, prop: string) {
          if (prop === 'exec')
            return async () => {
              const out: Array<[null, unknown]> = [];
              for (const op of ops) out.push([null, await op()]);
              return out;
            };
          return (...args: unknown[]) => {
            ops.push(() => client[prop](...args));
            return chain;
          };
        },
      },
    );
    return chain;
  };
  client.multi = jest.fn(multi);
  client.pipeline = jest.fn(multi);
  return {
    client,
    subscriber: { subscribe: jest.fn(), on: jest.fn(), quit: jest.fn() },
    url: 'redis://mock:6379',
    duplicate: jest.fn(() => client),
    bullConnection: jest.fn(() => ({})),
    ping: jest.fn().mockResolvedValue(true),
    store: { kv, hashes, sets, zsets },
  };
}

/** FeatureFlagService stand-in: a missing key is on for isEnabled and off for isExplicitlyEnabled, as in production. */
export function makeFlags(map: Record<string, boolean> = {}) {
  const flags = { ...map };
  return {
    isEnabled: jest.fn((k: string) => flags[k] ?? true),
    isExplicitlyEnabled: jest.fn((k: string) => flags[k] === true),
    update: jest.fn((k: string, v: boolean) => {
      flags[k] = v;
      return Promise.resolve({ key: k, enabled: v });
    }),
    getAll: jest.fn(() =>
      Promise.resolve(
        Object.entries(flags).map(([key, enabled]) => ({ key, enabled })),
      ),
    ),
    refreshCache: jest.fn().mockResolvedValue(undefined),
    set(k: string, v: boolean) {
      flags[k] = v;
    },
  };
}

/** ConfigService stand-in backed by a plain map. */
export function makeConfig(env: Record<string, unknown> = {}) {
  return {
    get: jest.fn((k: string, fallback?: unknown) =>
      env[k] === undefined ? fallback : env[k],
    ),
    getOrThrow: jest.fn((k: string) => {
      if (env[k] === undefined) throw new Error(`missing config ${k}`);
      return env[k];
    }),
  };
}

/**
 * QueueService stand-in. `worker()` captures the processor so a spec can run
 * a job by hand: `await queue.run('match', { name: 'advance', data })`.
 */
export function makeQueue() {
  const processors = new Map<string, (job: any) => unknown>();
  const removed: string[] = [];
  const q = {
    getJob: jest.fn().mockResolvedValue(null),
    remove: jest.fn((id: string) => {
      removed.push(id);
      return Promise.resolve(1);
    }),
  };
  return {
    runsWorkers: true,
    add: jest.fn(
      (
        _name: string,
        jobName: string,
        data: unknown,
        opts?: { jobId?: string },
      ) =>
        Promise.resolve({
          id: opts?.jobId ?? `job-${jobName}`,
          name: jobName,
          data,
        }),
    ),
    worker: jest.fn((name: string, processor: (job: any) => unknown) => {
      processors.set(name, processor);
      return { on: jest.fn(), close: jest.fn() };
    }),
    queue: jest.fn(() => q),
    run: (name: string, job: { name: string; data: unknown; id?: string }) => {
      const p = processors.get(name);
      if (!p) throw new Error(`no worker registered for ${name}`);
      return p(job);
    },
    processors,
    removed,
    q,
  };
}

/** RealtimeService stand-in that records every emit. */
export function makeRealtime() {
  const emitted: Array<{ to: string; event: string; payload: unknown }> = [];
  const rec =
    (kind: string) => (id: string, event: string, payload?: unknown) => {
      emitted.push({ to: `${kind}:${id}`, event, payload });
    };
  return {
    emitted,
    toRoom: jest.fn(rec('room')),
    toUser: jest.fn(rec('user')),
    toUsers: jest.fn((ids: string[], event: string, payload?: unknown) => {
      for (const id of ids) emitted.push({ to: `user:${id}`, event, payload });
    }),
    attach: jest.fn(),
    socketCount: jest.fn().mockResolvedValue(0),
    memberSockets: jest.fn().mockResolvedValue(0),
    setPresence: jest.fn().mockResolvedValue(undefined),
    touchPresence: jest.fn().mockResolvedValue(undefined),
    clearPresence: jest.fn().mockResolvedValue(undefined),
    presenceOf: jest.fn().mockResolvedValue({}),
    isOnline: jest.fn().mockResolvedValue(false),
    events: (event: string) => emitted.filter((e) => e.event === event),
  };
}

/** AuditService stand-in. */
export function makeAudit() {
  return { log: jest.fn().mockResolvedValue(undefined) };
}
