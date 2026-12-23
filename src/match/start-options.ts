import type { AnswerWay, ModeRules, PartyFlow } from '../mode/mode-rules';

/** What a host may choose for one match on top of the quiz, the mode and the level. */
export interface StartOptions {
  /** Play this many of the quiz's items; more than it has plays them all. */
  itemCount?: number | null;
  /** Seconds per item, replacing the mode's own (per-item timers only). */
  itemSeconds?: number | null;
  partyFlow?: PartyFlow | null;
  hostPlays?: boolean | null;
  answerWay?: AnswerWay | null;
}

export const ITEM_COUNT_RANGE = { min: 1, max: 100 } as const;
export const ITEM_SECONDS_RANGE = { min: 5, max: 120 } as const;
export const PARTY_FLOWS: readonly PartyFlow[] = ['referee', 'table'];
export const ANSWER_WAYS: readonly AnswerWay[] = ['choices', 'typing'];

/** Above this many players the table flow shows who answered, not what. */
export const PEER_FEED_MAX_PLAYERS = 12;

function intWithin(v: unknown, range: { min: number; max: number }): boolean {
  return (
    Number.isInteger(v) &&
    (v as number) >= range.min &&
    (v as number) <= range.max
  );
}

/** One message per option a client sent in a shape the server does not take. */
export function startOptionErrors(o: StartOptions): string[] {
  const errors: string[] = [];
  if (o.itemCount != null && !intWithin(o.itemCount, ITEM_COUNT_RANGE))
    errors.push(
      `itemCount must be an integer from ${ITEM_COUNT_RANGE.min} to ${ITEM_COUNT_RANGE.max}`,
    );
  if (o.itemSeconds != null && !intWithin(o.itemSeconds, ITEM_SECONDS_RANGE))
    errors.push(
      `itemSeconds must be an integer from ${ITEM_SECONDS_RANGE.min} to ${ITEM_SECONDS_RANGE.max}`,
    );
  if (o.partyFlow != null && !PARTY_FLOWS.includes(o.partyFlow))
    errors.push('partyFlow must be referee or table');
  if (o.hostPlays != null && typeof o.hostPlays !== 'boolean')
    errors.push('hostPlays must be a boolean');
  if (o.answerWay != null && !ANSWER_WAYS.includes(o.answerWay))
    errors.push('answerWay must be choices or typing');
  return errors;
}

/**
 * The rules one match plays by. Explicit seconds replace whatever the level
 * made of the mode's timer; the party keys only reach party modes, and a
 * `referee` flow is stored as no key at all, so a match that opts into nothing
 * keeps the mode's rules unchanged. The same goes for `choices`, the answer
 * way everyone had before; a Bingo card is tapped, so typing never reaches it.
 */
export function withStartOptions(base: ModeRules, o: StartOptions): ModeRules {
  const { answerWay: stored, ...plain } = base;
  const typing = o.answerWay === 'typing' && !base.bingo.enabled;
  const rules: ModeRules = typing
    ? { ...plain, answerWay: 'typing' }
    : stored
      ? plain
      : base;
  const seconds =
    o.itemSeconds != null && rules.timer.kind === 'perItem'
      ? o.itemSeconds
      : rules.timer.seconds;
  if (!rules.party.enabled)
    return seconds === rules.timer.seconds
      ? rules
      : { ...rules, timer: { ...rules.timer, seconds } };
  const { flow: modeFlow, ...party } = rules.party;
  const flow = o.partyFlow ?? modeFlow;
  return {
    ...rules,
    timer: { ...rules.timer, seconds },
    party: {
      ...party,
      hostPlays: o.hostPlays ?? party.hostPlays,
      ...(flow === 'table' && { flow }),
    },
  };
}

/**
 * `count` of the items, or all of them when there are no more than that. An
 * order that is already random is cut; an authored order keeps its sequence.
 */
export function sampleItems<T>(
  order: T[],
  count: number | null | undefined,
  o: { alreadyRandom: boolean; rng?: () => number },
): T[] {
  if (count == null || count >= order.length) return order;
  const n = Math.max(1, Math.floor(count));
  if (o.alreadyRandom) return order.slice(0, n);
  const rng = o.rng ?? Math.random;
  const idx = order.map((_, i) => i);
  for (let i = idx.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(rng() * (i + 1)));
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  return idx
    .slice(0, n)
    .sort((a, b) => a - b)
    .map((i) => order[i]);
}
