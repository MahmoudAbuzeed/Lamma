import { makeMatchRedis } from '../../../test/kit/engine';
import { AflamState } from './aflam-state';
import type { AflamTurn, AflamTurnSummary } from './aflam.types';

const turn = (patch: Partial<AflamTurn> = {}): AflamTurn => ({
  turnIdx: 0,
  epoch: 1,
  team: 0,
  actorUserId: 'u1',
  suggested: ['af001'],
  offered: ['af001'],
  reshuffles: 0,
  pick: null,
  outcome: null,
  guessedBy: null,
  ms: 0,
  ...patch,
});

const summary = (turnIdx: number): AflamTurnSummary => ({
  turnIdx,
  team: turnIdx % 2 === 0 ? 0 : 1,
  actorUserId: 'u1',
  title: 'اللمبي',
  source: 'list',
  outcome: 'guessed',
  guessedBy: null,
  ms: 1000,
});

function setup() {
  const redis = makeMatchRedis();
  return { redis, state: new AflamState(redis.client as never) };
}

describe('AflamState', () => {
  it('keeps the side that starts and the seat order', async () => {
    const { state } = setup();
    expect(await state.info('m1')).toEqual({ first: 0, order: [] });
    await state.init('m1', { first: 1, order: ['a', 'b'] });
    expect(await state.info('m1')).toEqual({ first: 1, order: ['a', 'b'] });
  });

  it('seats a newcomer last, once', async () => {
    const { state } = setup();
    await state.init('m1', { first: 0, order: ['a', 'b'] });
    await state.seat('m1', 'c');
    await state.seat('m1', 'c');
    await state.seat('m1', 'a');
    expect((await state.info('m1')).order).toEqual(['a', 'b', 'c']);
    // A match whose order was lost still takes the seat.
    await state.seat('other', 'z');
    expect((await state.info('other')).order).toEqual(['z']);
  });

  it('seats two newcomers who arrive together', async () => {
    const { state } = setup();
    await state.init('m1', { first: 0, order: ['a'] });
    await Promise.all([state.seat('m1', 'b'), state.seat('m1', 'c')]);
    expect((await state.info('m1')).order.sort()).toEqual(['a', 'b', 'c']);
  });

  it('opens a turn once for callers of the same transition', async () => {
    const { state } = setup();
    const [a, b] = await Promise.all([
      state.openTurn('m1', turn({ actorUserId: 'u1' })),
      state.openTurn('m1', turn({ actorUserId: 'u2' })),
    ]);
    expect(a).toEqual(b);
    expect(await state.turn('m1', 0)).toEqual(a);
    expect(await state.turn('m1', 1)).toBe(null);
  });

  it('replaces the record of a turn that is played again, and keeps a newer one', async () => {
    const { state } = setup();
    const first = turn({ pick: { title: 'x' } as never, reshuffles: 2 });
    await state.openTurn('m1', first);
    const again = await state.openTurn('m1', turn({ epoch: 9 }));
    expect(again).toMatchObject({ epoch: 9, pick: null, reshuffles: 0 });
    expect(await state.turn('m1', 0)).toEqual(again);
    // A caller that is behind gets what is stored and overwrites nothing.
    expect(await state.openTurn('m1', turn({ epoch: 4 }))).toEqual(again);
    expect((await state.turn('m1', 0))?.epoch).toBe(9);
  });

  it('changes a turn only from the value the caller read', async () => {
    const { state } = setup();
    await state.openTurn('m1', turn());
    const raw = (await state.turnRaw('m1', 0))!;
    const picked = turn({ pick: { title: 'a' } as never });
    expect(await state.casTurn('m1', raw, picked)).toBe(true);
    expect(
      await state.casTurn('m1', raw, turn({ pick: { title: 'b' } as never })),
    ).toBe(false);
    expect(await state.turn('m1', 0)).toEqual(picked);
    expect(await state.casTurn('nope', raw, picked)).toBe(false);
  });

  it('saveTurn overwrites the record', async () => {
    const { state } = setup();
    await state.openTurn('m1', turn());
    await state.saveTurn('m1', turn({ outcome: 'passed', ms: 5 }));
    expect(await state.turn('m1', 0)).toMatchObject({
      outcome: 'passed',
      ms: 5,
    });
  });

  it('lists the finished turns in order, the corrected one once', async () => {
    const { state } = setup();
    expect(await state.turns('m1')).toEqual([]);
    for (const idx of [2, 0, 1]) await state.finishTurn('m1', summary(idx));
    await state.finishTurn('m1', { ...summary(1), outcome: 'timeout' });
    const turns = await state.turns('m1');
    expect(turns.map((t) => t.turnIdx)).toEqual([0, 1, 2]);
    expect(turns[1].outcome).toBe('timeout');
  });

  it('remembers the titles a room has played', async () => {
    const { state, redis } = setup();
    expect(await state.used('r1')).toEqual([]);
    await state.markUsed('r1', 'af001');
    await state.markUsed('r1', 'af002');
    await state.markUsed('r1', 'af001');
    expect((await state.used('r1')).sort()).toEqual(['af001', 'af002']);
    expect(redis.client.expire).toHaveBeenCalledWith(
      'room:r1:aflam:used',
      24 * 3600,
    );
  });

  it('gives every key of the match another six hours', async () => {
    const { state, redis } = setup();
    await state.touch('m1');
    expect(redis.client.expire.mock.calls).toEqual(
      [
        'match:m1',
        'match:m1:ctx',
        'match:m1:players',
        'match:m1:seq',
        'match:m1:aflam',
        'match:m1:aflam:turns',
      ].map((key) => [key, 6 * 3600]),
    );
  });
});
