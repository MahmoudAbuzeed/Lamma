import { JsonSchemaService } from '../common/schema/json-schema.service';
import { applyDifficulty } from '../mode/difficulty';
import { OFFICIAL_MODES, isTable, mergeRules } from '../mode/mode-rules';
import {
  sampleItems,
  startOptionErrors,
  withStartOptions,
} from './start-options';

const PARTY = mergeRules({
  timer: { kind: 'perItem', seconds: 30 },
  party: { enabled: true },
});

describe('startOptionErrors', () => {
  it('passes nothing, nulls and values in range', () => {
    expect(startOptionErrors({})).toEqual([]);
    expect(
      startOptionErrors({
        itemCount: null,
        itemSeconds: null,
        partyFlow: null,
        hostPlays: null,
      }),
    ).toEqual([]);
    expect(
      startOptionErrors({
        itemCount: 1,
        itemSeconds: 120,
        partyFlow: 'table',
        hostPlays: false,
      }),
    ).toEqual([]);
  });

  it('names every option that is out of range or the wrong type', () => {
    expect(
      startOptionErrors({
        itemCount: 101,
        itemSeconds: 4,
        partyFlow: 'loud' as never,
        hostPlays: 1 as never,
        answerWay: 'voice' as never,
      }),
    ).toEqual([
      'itemCount must be an integer from 1 to 100',
      'itemSeconds must be an integer from 5 to 120',
      'partyFlow must be referee or table',
      'hostPlays must be a boolean',
      'answerWay must be choices or typing',
    ]);
    expect(startOptionErrors({ itemCount: '5' as never })).toHaveLength(1);
    expect(startOptionErrors({ itemSeconds: 12.5 })).toHaveLength(1);
  });
});

describe('withStartOptions', () => {
  it('returns the same rules when nothing is asked', () => {
    const classic = mergeRules();
    expect(withStartOptions(classic, {})).toBe(classic);
    expect(withStartOptions(PARTY, {})).toEqual(PARTY);
    expect(withStartOptions(PARTY, {}).party).not.toHaveProperty('flow');
  });

  it('turns a party into the table flow with a playing host', () => {
    const r = withStartOptions(PARTY, { partyFlow: 'table', hostPlays: true });
    expect(r.party).toEqual({ ...PARTY.party, hostPlays: true, flow: 'table' });
    expect(isTable(r)).toBe(true);
    expect(isTable(PARTY)).toBe(false);
    expect(PARTY.party).not.toHaveProperty('flow');
  });

  it('keeps a mode’s own table flow, and referee asked for the match removes it', () => {
    const table = mergeRules({
      timer: { kind: 'perItem', seconds: 30 },
      party: { enabled: true, flow: 'table' },
    });
    expect(withStartOptions(table, {}).party.flow).toBe('table');
    expect(
      withStartOptions(table, { partyFlow: 'referee' }).party,
    ).not.toHaveProperty('flow');
    expect(withStartOptions(table, { hostPlays: false }).party.hostPlays).toBe(
      false,
    );
  });

  it('never gives the party keys to a mode that is not a party', () => {
    const speed = mergeRules({ timer: { kind: 'perItem', seconds: 5 } });
    const r = withStartOptions(speed, { partyFlow: 'table', hostPlays: true });
    expect(r.party).toEqual(speed.party);
    expect(isTable(r)).toBe(false);
  });

  it('explicit seconds replace a per-item timer, whatever the level made of it', () => {
    const hard = applyDifficulty(PARTY, 'HARD');
    expect(hard.timer.seconds).toBe(21);
    expect(withStartOptions(hard, { itemSeconds: 45 }).timer).toEqual({
      kind: 'perItem',
      seconds: 45,
    });
    expect(hard.timer.seconds).toBe(21);
  });

  it('leaves a whole-quiz timer and an untimed mode alone', () => {
    const classic = mergeRules();
    expect(withStartOptions(classic, { itemSeconds: 45 })).toBe(classic);
    const untimed = mergeRules({ timer: { kind: 'none', seconds: 0 } });
    expect(withStartOptions(untimed, { itemSeconds: 45 }).timer.seconds).toBe(
      0,
    );
  });

  it('typing is written into the rules, and choices leave them as they were', () => {
    const classic = mergeRules();
    expect(withStartOptions(classic, { answerWay: 'typing' }).answerWay).toBe(
      'typing',
    );
    expect(withStartOptions(PARTY, { answerWay: 'typing' }).answerWay).toBe(
      'typing',
    );
    expect(withStartOptions(classic, { answerWay: 'choices' })).toBe(classic);
    expect(withStartOptions(classic, { answerWay: null })).toBe(classic);
    // A rematch starts from the mode, so an old way never sticks.
    expect(
      withStartOptions({ ...classic, answerWay: 'typing' }, {}),
    ).not.toHaveProperty('answerWay');
  });

  it('a Bingo card is tapped, so typing never reaches it', () => {
    const bingo = mergeRules({ bingo: { enabled: true, size: 4 } });
    expect(withStartOptions(bingo, { answerWay: 'typing' })).not.toHaveProperty(
      'answerWay',
    );
  });

  it('every official mode with any option still passes the rules schema', () => {
    const schema = new JsonSchemaService();
    for (const mode of OFFICIAL_MODES) {
      const r = withStartOptions(mergeRules(mode.rules), {
        itemSeconds: 60,
        partyFlow: 'table',
        hostPlays: true,
        answerWay: 'typing',
      });
      expect(schema.validate('mode-rules', r)).toEqual([]);
    }
    expect(
      schema.validate('mode-rules', {
        ...PARTY,
        party: { ...PARTY.party, flow: 'loud' },
      }),
    ).not.toEqual([]);
  });
});

describe('sampleItems', () => {
  const order = ['a', 'b', 'c', 'd', 'e'];

  it('returns the list itself when no count, or a count that covers it, is asked', () => {
    expect(sampleItems(order, undefined, { alreadyRandom: false })).toBe(order);
    expect(sampleItems(order, null, { alreadyRandom: false })).toBe(order);
    expect(sampleItems(order, 5, { alreadyRandom: false })).toBe(order);
    expect(sampleItems(order, 20, { alreadyRandom: true })).toBe(order);
  });

  it('cuts an order that is already random', () => {
    expect(sampleItems(order, 2, { alreadyRandom: true })).toEqual(['a', 'b']);
  });

  it('draws from an authored order and keeps its sequence', () => {
    const seen = new Set<string>();
    let n = 0;
    const rng = () => (n += 0.37) % 1;
    for (let i = 0; i < 40; i++) {
      const picked = sampleItems(order, 3, { alreadyRandom: false, rng });
      expect(picked).toHaveLength(3);
      expect(new Set(picked).size).toBe(3);
      expect([...picked].sort()).toEqual(picked);
      picked.forEach((p) => seen.add(p));
    }
    expect(seen.size).toBe(5);
  });

  it('the draw follows the rng and survives one that returns 1', () => {
    expect(
      sampleItems(order, 2, { alreadyRandom: false, rng: () => 0 }),
    ).toEqual(sampleItems(order, 2, { alreadyRandom: false, rng: () => 0 }));
    expect(
      sampleItems(order, 2, { alreadyRandom: false, rng: () => 1 }),
    ).toHaveLength(2);
    expect(sampleItems(order, 0.4, { alreadyRandom: false })).toHaveLength(1);
  });
});
