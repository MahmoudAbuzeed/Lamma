import {
  APPLE_CHALLENGE_TTL_SECONDS,
  AppleChallengeStore,
} from './apple-challenge.store';
import { makeRedis } from '../../test/kit/mocks';

function setup() {
  const redis = makeRedis();
  return { redis, store: new AppleChallengeStore(redis as any) };
}

describe('AppleChallengeStore', () => {
  it('issues a fresh id and nonce each time, kept for ten minutes', async () => {
    const { store, redis } = setup();
    const a = await store.issue();
    const b = await store.issue();
    expect(a.challengeId).toMatch(/^[0-9a-f-]{36}$/);
    expect(a.nonce).toMatch(/^[\w-]{43}$/);
    expect(b.challengeId).not.toBe(a.challengeId);
    expect(b.nonce).not.toBe(a.nonce);
    expect(redis.client.set).toHaveBeenCalledWith(
      `apple:challenge:${a.challengeId}`,
      a.nonce,
      'EX',
      APPLE_CHALLENGE_TTL_SECONDS,
    );
    expect(APPLE_CHALLENGE_TTL_SECONDS).toBe(600);
  });

  it('gives the nonce back once', async () => {
    const { store } = setup();
    const { challengeId, nonce } = await store.issue();
    expect(await store.consume(challengeId)).toBe(nonce);
    expect(await store.consume(challengeId)).toBeNull();
  });

  it('knows nothing of an id it did not issue', async () => {
    const { store } = setup();
    await store.issue();
    expect(
      await store.consume('3f1c1b7e-0000-4000-8000-000000000000'),
    ).toBeNull();
  });
});
