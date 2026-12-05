/**
 * What a draft, a publish and the admins are told of a quiz under the
 * content rules, and which findings stop a publish. Pure.
 */
import {
  AYAH_FAULTS,
  PolicyChange,
  PolicyCode,
  PolicyHit,
  PolicyResult,
  describeHit,
} from './content-policy';
import type { PolicyRule } from './lexicon';

/** One finding as the API gives it (the `errors` of `CONTENT_POLICY`, a draft's `policy`). */
export interface PolicyViolation {
  rule: PolicyRule;
  code: PolicyCode;
  /** Where: `title`, `tags[1]`, `items[3].prompt.text`. */
  path: string;
  itemId?: string;
  /** The words that were found. */
  term?: string;
  /** The same in one English line. */
  message: string;
}

export interface PolicyReport {
  /** Certain. See `refusedViolations` for which of them stop a publish. */
  violations: PolicyViolation[];
  /** For a reviewer's judgement: these never stop a publish by themselves. */
  notes: PolicyViolation[];
  /** The ayahs a publish writes with their tashkil. */
  ayahs: PolicyChange[];
}

export const violationOf = (hit: PolicyHit): PolicyViolation => ({
  rule: hit.rule,
  code: hit.code,
  path: hit.path,
  ...(hit.itemId && { itemId: hit.itemId }),
  ...(hit.term && { term: hit.term }),
  message: describeHit(hit),
});

export function policyReport(
  result: Pick<PolicyResult, 'blocked' | 'review' | 'changes'>,
): PolicyReport {
  return {
    violations: result.blocked.map(violationOf),
    notes: result.review.map(violationOf),
    ayahs: result.changes,
  };
}

/**
 * The violations that stop a publish. Naming Israel always does. A god, a
 * feast or a scripture that is not Islam's does wherever no admin reads the
 * quiz before players do; in the admins' queue it waits flagged instead,
 * because a word list cannot tell a person's name from a god's.
 */
export function refusedViolations(
  report: Pick<PolicyReport, 'violations'>,
  reviewed: boolean,
): PolicyViolation[] {
  return report.violations.filter((v) => v.rule === 'palestine' || !reviewed);
}

/** What the admins' notes on a quiz keep of a report (`reviewNotes.policy`). */
export interface PolicyNotes {
  violations: PolicyViolation[];
  notes: PolicyViolation[];
  checkedAt: string;
}

export function policyNotes(report: PolicyReport, now: Date): PolicyNotes {
  return {
    violations: report.violations,
    notes: report.notes,
    checkedAt: now.toISOString(),
  };
}

/**
 * True when the admins should look twice: a certain finding, or an ayah that
 * is not the mushaf's wording. Reads what `policyNotes` stored, so it takes
 * whatever the column holds.
 */
export function policyFlags(stored: unknown): boolean {
  const notes = stored as Partial<PolicyNotes> | null | undefined;
  if (!notes || typeof notes !== 'object') return false;
  const list = (value: unknown): PolicyViolation[] =>
    Array.isArray(value) ? (value as PolicyViolation[]) : [];
  return (
    list(notes.violations).length > 0 ||
    list(notes.notes).some((n) => AYAH_FAULTS.includes(n?.code))
  );
}
