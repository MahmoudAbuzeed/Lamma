import {
  EMPTY_RECORD,
  mirrored,
  pairOf,
  pendingReset,
  RESET_REQUEST_TTL_MS,
  resetRequestCutoff,
} from './head-to-head';

const NOW = new Date('2026-12-23T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);

describe('pairOf', () => {
  it('gives one order whoever asks', () => {
    expect(pairOf('b', 'a')).toEqual({ userLowId: 'a', userHighId: 'b' });
    expect(pairOf('a', 'b')).toEqual(pairOf('b', 'a'));
  });
});

describe('pendingReset', () => {
  it('is null with no row or no request', () => {
    expect(pendingReset(null, 'me', NOW)).toBeNull();
    expect(pendingReset(undefined, 'me', NOW)).toBeNull();
    expect(
      pendingReset(
        { resetRequestedById: null, resetRequestedAt: null },
        'me',
        NOW,
      ),
    ).toBeNull();
    expect(
      pendingReset(
        { resetRequestedById: 'me', resetRequestedAt: null },
        'me',
        NOW,
      ),
    ).toBeNull();
  });

  it('says who asked, as the reader sees it, and when it runs out', () => {
    const row = { resetRequestedById: 'me', resetRequestedAt: ago(60_000) };
    expect(pendingReset(row, 'me', NOW)).toEqual({
      requestedBy: 'me',
      byMe: true,
      requestedAt: row.resetRequestedAt,
      expiresAt: new Date(
        row.resetRequestedAt.getTime() + RESET_REQUEST_TTL_MS,
      ),
    });
    expect(pendingReset(row, 'them', NOW)?.byMe).toBe(false);
  });

  it('stops waiting once the time is up', () => {
    const at = (ms: number) => ({
      resetRequestedById: 'them',
      resetRequestedAt: ago(ms),
    });
    expect(
      pendingReset(at(RESET_REQUEST_TTL_MS - 1), 'me', NOW),
    ).not.toBeNull();
    expect(pendingReset(at(RESET_REQUEST_TTL_MS), 'me', NOW)).toBeNull();
    expect(pendingReset(at(RESET_REQUEST_TTL_MS + 1), 'me', NOW)).toBeNull();
    expect(resetRequestCutoff(NOW)).toEqual(ago(RESET_REQUEST_TTL_MS));
  });
});

describe('mirrored', () => {
  it('swaps wins and losses and keeps the rest', () => {
    const mine = {
      played: 9,
      wins: 5,
      losses: 2,
      draws: 1,
      together: 1,
      lastPlayedAt: NOW,
    };
    expect(mirrored(mine)).toEqual({ ...mine, wins: 2, losses: 5 });
    expect(mirrored(EMPTY_RECORD)).toEqual(EMPTY_RECORD);
  });
});
