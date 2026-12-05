/**
 * What the audit of a database does with one quiz that is already published
 * (prisma/tasks/content-policy-audit.ts), and what it reads in a map drawing.
 * Pure: the task does the reading and the writing.
 */
import type { PolicyResult } from './content-policy';
import { scanTerms } from './lexicon';
import { isBlockedRegion } from './palestine';

/**
 * - `catalogue`: seeded from content/catalog; its files are checked there and
 *   the seed publishes them, so the audit only reports.
 * - `ai_shelf`: written by the pack generator, read by nobody before a player.
 * - `player`: everything else (players' quizzes, private packs, house packs
 *   made in the admin pages).
 */
export type AuditKind = 'catalogue' | 'ai_shelf' | 'player';

export interface AuditSubject {
  kind: AuditKind;
  /** Listed where every player sees it. */
  isPublic: boolean;
  /** `reviewNotes.verdict` as stored. */
  verdict?: string;
  /** `reviewNotes.promptVersion` of a generated quiz. */
  promptVersion?: number;
}

export interface AuditOptions {
  /** The pack generator's prompt version today. */
  promptVersion: number;
  /** Take a public quiz with a certain finding out of the lists, into the admins' queue. */
  unlist: boolean;
  /** Write the tashkil into published quizzes. */
  vowel: boolean;
}

export interface AuditPlan {
  /** The quiz leaves Lamma (`REMOVED`). */
  remove: boolean;
  /** A generated quiz is no longer dealt into new packs. */
  stale: boolean;
  /** The findings go into the admins' notes on the quiz. */
  note: boolean;
  /** Out of the public lists, back to the admins' queue (`REVIEW`). */
  unlist: boolean;
  /** Its ayahs are written with their tashkil. */
  vowel: boolean;
}

const NOTHING: AuditPlan = {
  remove: false,
  stale: false,
  note: false,
  unlist: false,
  vowel: false,
};

export function auditPlan(
  subject: AuditSubject,
  result: Pick<PolicyResult, 'blocked' | 'review' | 'changes' | 'quotes'>,
  options: AuditOptions,
): AuditPlan {
  const certain = result.blocked.length > 0;
  const found = certain || result.review.length > 0;
  if (subject.kind === 'catalogue') return NOTHING;
  if (subject.kind === 'ai_shelf') {
    if (certain) return { ...NOTHING, remove: true };
    // Written before the rules, or holding what the generator's guard refuses today.
    const old = (subject.promptVersion ?? 0) < options.promptVersion;
    return {
      ...NOTHING,
      stale:
        subject.verdict === 'pass' &&
        (old || found || result.quotes.length > 0),
    };
  }
  return {
    ...NOTHING,
    note: found,
    unlist: options.unlist && certain && subject.isPublic,
    vowel: options.vowel && result.changes.length > 0,
  };
}

const ATTRIBUTE =
  /\b(?:id|name|title|class|aria-label|data-[\w-]+)\s*=\s*"([^"]*)"/gu;
const TAG = /<[^>]*>/gu;

/**
 * What a map's SVG holds that Lamma does not draw or name: a region id
 * (`IL`, `ISR`, `IL-…`) in an attribute, or the name in an attribute or a label.
 */
export function svgProblems(svg: string): string[] {
  const out = new Set<string>();
  for (const m of svg.matchAll(ATTRIBUTE)) {
    const value = m[1].trim();
    if (value.split(/\s+/u).some(isBlockedRegion)) out.add(`region ${value}`);
    for (const hit of scanTerms(value))
      if (hit.rule === 'palestine' && hit.level === 'block')
        out.add(`name «${hit.term}»`);
  }
  for (const hit of scanTerms(svg.replace(TAG, ' ')))
    if (hit.rule === 'palestine' && hit.level === 'block')
      out.add(`name «${hit.term}»`);
  return [...out];
}
