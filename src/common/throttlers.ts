/** Global rate limits, applied per client by UserThrottlerGuard. */
export const THROTTLERS = [
  { name: 'short', ttl: 1000, limit: 10 },
  { name: 'medium', ttl: 10_000, limit: 60 },
  { name: 'long', ttl: 60_000, limit: 300 },
] as const;

/**
 * Argument for @SkipThrottle. A bare @SkipThrottle() only skips a throttler
 * named "default", and every throttler here is named.
 */
export const SKIP_ALL_THROTTLERS: Record<string, boolean> = Object.fromEntries(
  THROTTLERS.map((t) => [t.name, true]),
);
