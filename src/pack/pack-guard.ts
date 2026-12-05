/**
 * Guardrails applied to model output before anything is persisted. Pure, so each
 * rule is unit-tested; the generator treats any problem as "degrade, never publish".
 */
import type { QuizDocument } from '../quiz/quiz-document';
import { normalize } from '../answer-match/normalize';
import type { AyahIndex } from '../content-policy/ayah';
import {
  PolicyInput,
  checkContent,
  describeHit,
} from '../content-policy/content-policy';
import {
  PACK_GENERATED_MAX_ITEMS,
  PACK_GENERATED_MIN_ITEMS,
} from './pack.constants';

const URL_RE = /(https?:\/\/|www\.)/i;

/** Structural rules for a generated quiz beyond the document schema. */
export function structuralProblems(doc: QuizDocument): string[] {
  const problems: string[] = [];
  const items = doc.items ?? [];
  if (items.length < PACK_GENERATED_MIN_ITEMS)
    problems.push(`too few items (${items.length})`);
  if (items.length > PACK_GENERATED_MAX_ITEMS)
    problems.push(`too many items (${items.length})`);
  if (doc.media && Object.keys(doc.media).length)
    problems.push('media is not allowed');
  const prompts = new Set<string>();
  for (const item of items) {
    const id = item.id;
    if (item.prompt?.kind !== 'text' || !item.prompt.text?.trim())
      problems.push(`${id}: prompt must be text`);
    const text = item.prompt?.text ?? '';
    const key = normalize(text);
    if (key && prompts.has(key)) problems.push(`${id}: duplicate prompt`);
    prompts.add(key);
    if (!item.explanation?.trim())
      problems.push(`${id}: explanation is required`);
    const blob = JSON.stringify(item);
    if (URL_RE.test(blob)) problems.push(`${id}: links are not allowed`);
    const input = item.input;
    switch (input?.kind) {
      case 'mcq': {
        const options = input.options ?? [];
        if (options.length !== 4)
          problems.push(`${id}: mcq needs exactly 4 options`);
        if (options.some((o) => !o.text?.trim()))
          problems.push(`${id}: every option needs text`);
        const texts = new Set(options.map((o) => normalize(o.text ?? '')));
        if (texts.size !== options.length)
          problems.push(`${id}: options repeat`);
        if (!options.some((o) => o.id === input.correctOptionId))
          problems.push(`${id}: correct option missing`);
        break;
      }
      case 'typed':
      case 'true_false':
        if (input.kind === 'typed') {
          if (!item.answer?.canonical?.trim())
            problems.push(`${id}: typed answer missing`);
          if (!(item.answer?.aliases ?? []).length)
            problems.push(`${id}: typed answer needs at least one alias`);
        }
        break;
      default:
        problems.push(`${id}: input ${input?.kind} is not allowed in a pack`);
    }
  }
  return problems;
}

/**
 * Lamma's content rules for text no person reads before a player does: any
 * sign at all, the doubtful ones too, and any wording of the Quran (a
 * generated quiz never quotes it, so nothing here needs its tashkil).
 */
export function contentRuleProblems(
  input: PolicyInput,
  index: AyahIndex,
): string[] {
  const result = checkContent(input, index);
  return [
    ...[...result.blocked, ...result.review].map(describeHit),
    ...result.quotes.map(
      (quote) =>
        `${quote.itemId ?? quote.path}: quotes the Quran, which a generated quiz never does`,
    ),
  ];
}

export interface VerifierIssue {
  itemId?: string;
  kind?: string;
  note?: string;
}

export interface VerifierVerdict {
  verdict?: 'pass' | 'flag';
  issues?: VerifierIssue[];
  summary?: string;
  suggestedTags?: string[];
  suggestedDifficulty?: string;
}

const REJECT_KINDS = new Set(['factual', 'offensive', 'policy']);
const DROP_KINDS = new Set(['ambiguous', 'duplicate_option']);

export type VerdictOutcome =
  | { ok: true; doc: QuizDocument; dropped: string[] }
  | { ok: false; reason: string };

/**
 * A factual, offensive or policy issue rejects the whole quiz regardless of the
 * headline verdict; ambiguous or duplicate-option items are dropped while enough
 * remain; grammar notes are ignored.
 */
export function applyVerdict(
  doc: QuizDocument,
  verdict: VerifierVerdict,
  minItems = PACK_GENERATED_MIN_ITEMS,
): VerdictOutcome {
  const issues = Array.isArray(verdict.issues) ? verdict.issues : [];
  const blocking = issues.find((i) => REJECT_KINDS.has(i.kind ?? ''));
  if (blocking)
    return {
      ok: false,
      reason: `${blocking.kind}: ${(blocking.note ?? '').slice(0, 160)}`,
    };
  const drop = new Set(
    issues
      .filter((i) => DROP_KINDS.has(i.kind ?? '') && i.itemId)
      .map((i) => i.itemId as string),
  );
  const kept = doc.items.filter((i) => !drop.has(i.id));
  if (kept.length < minItems)
    return {
      ok: false,
      reason: `only ${kept.length} items survive the verifier`,
    };
  if (verdict.verdict === 'flag' && !issues.length)
    return { ok: false, reason: 'flagged without details' };
  return { ok: true, doc: { ...doc, items: kept }, dropped: [...drop] };
}

export interface ThemePick {
  candidateId: string;
  title: string;
  description: string | null;
}

/**
 * The model may only choose among the candidates it was given, and the name
 * it gives the pack stands under the content rules like any other text.
 */
export function validateThemePick(
  raw: unknown,
  candidateIds: string[],
  index: AyahIndex,
): ThemePick | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const candidateId = typeof r.candidateId === 'string' ? r.candidateId : '';
  if (!candidateIds.includes(candidateId)) return null;
  const title = typeof r.title === 'string' ? r.title.trim() : '';
  if (!title || title.length > 60 || URL_RE.test(title)) return null;
  const description =
    typeof r.description === 'string' ? r.description.trim() : '';
  if (description.length > 160 || URL_RE.test(description)) return null;
  if (contentRuleProblems({ title, description }, index).length) return null;
  return { candidateId, title, description: description || null };
}
