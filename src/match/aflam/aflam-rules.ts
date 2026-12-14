import type { ModeRules } from '../../mode/mode-rules';

/** What a host may choose for one Aflam match. */
export interface AflamOptions {
  /** Points a team needs to win. */
  targetScore?: number | null;
  /** Seconds the actor has on stage. */
  actSeconds?: number | null;
}

export const TARGET_SCORE_RANGE = { min: 3, max: 30 } as const;
export const ACT_SECONDS_RANGE = { min: 30, max: 300 } as const;

function intWithin(v: unknown, range: { min: number; max: number }): boolean {
  return (
    Number.isInteger(v) &&
    (v as number) >= range.min &&
    (v as number) <= range.max
  );
}

/** One message per option a client sent in a shape the server does not take. */
export function aflamOptionErrors(o: AflamOptions): string[] {
  const errors: string[] = [];
  if (o.targetScore != null && !intWithin(o.targetScore, TARGET_SCORE_RANGE))
    errors.push(
      `targetScore must be an integer from ${TARGET_SCORE_RANGE.min} to ${TARGET_SCORE_RANGE.max}`,
    );
  if (o.actSeconds != null && !intWithin(o.actSeconds, ACT_SECONDS_RANGE))
    errors.push(
      `actSeconds must be an integer from ${ACT_SECONDS_RANGE.min} to ${ACT_SECONDS_RANGE.max}`,
    );
  return errors;
}

/** The rules one Aflam match plays by; a match that opts into nothing keeps the mode's. */
export function withAflamOptions(rules: ModeRules, o: AflamOptions): ModeRules {
  if (!rules.aflam.enabled) return rules;
  const targetScore = o.targetScore ?? rules.aflam.targetScore;
  const actSeconds = o.actSeconds ?? rules.aflam.actSeconds;
  if (
    targetScore === rules.aflam.targetScore &&
    actSeconds === rules.aflam.actSeconds
  )
    return rules;
  return { ...rules, aflam: { ...rules.aflam, targetScore, actSeconds } };
}
