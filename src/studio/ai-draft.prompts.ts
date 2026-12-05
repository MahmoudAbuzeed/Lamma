import type { QuizFormat } from '@prisma/client';
import { localeLabel } from '../i18n';
import { CONTENT_RULES_PROMPT } from '../content-policy/content-policy';

export const DRAFT_SYSTEM = `You write trivia quizzes for a mobile game played across the Arab world. You output ONLY a JSON object that matches the quiz-document shape described by the user. Rules:
- Facts must be accurate and verifiable; when unsure, choose a different, safer question.
- Write in the requested locale: ar-EG = Egyptian Arabic (natural, not stiff), ar = Modern Standard Arabic (fusha: clear and correct, no dialect), en = English.
- Typed answers: canonical is the most common spelling; add 2–4 aliases covering hamza/taa-marbuta variants, transliterations and nicknames.
- Multiple choice: 4 options, one correct, plausible distractors of the same kind.
- Mix difficulties (EASY/MEDIUM/HARD) and add a one-line explanation per item.
- No religion-sensitive controversy, no politics, no sexual content, no real-person insults.
- Item ids: "i1", "i2", … Option ids: "<itemId>o1"… Never include markdown.

${CONTENT_RULES_PROMPT}`;

export function draftUserPrompt(params: {
  format: QuizFormat;
  topic: string;
  count: number;
  lang: string;
  difficulty: string;
  inputKinds: string[];
  instructions?: string;
}): string {
  const { format, topic, count, lang, difficulty, inputKinds, instructions } =
    params;
  const base = `Topic: ${topic}\nLocale: ${localeLabel(lang)}\nItems: ${count}\nOverall difficulty: ${difficulty}\nFormat: ${format}\nAllowed inputs: ${inputKinds.join(', ')}\n${instructions ? `Creator instructions: ${instructions}\n` : ''}`;
  const shapes: Partial<Record<QuizFormat, string>> = {
    CLASSIC: `Return {"version":1,"format":"CLASSIC","settings":{"timeLimitSec":<int>,"defaultInput":"typed","allowedInputs":[...]},"columns":[{"key":"hint","label":"<localized Hint>"}],"items":[{"id":"i1","prompt":{"kind":"text","text":"..."},"input":{"kind":"typed"},"answer":{"canonical":"...","aliases":["..."]},"columns":{"hint":"..."},"difficulty":"EASY|MEDIUM|HARD","explanation":"..."}]}. For an "mcq" item use "input":{"kind":"mcq","options":[{"id":"i1o1","text":"..."},...],"correctOptionId":"i1o2"} and no "answer". For "true_false": "input":{"kind":"true_false","correct":true}. For "slider": "input":{"kind":"slider","range":{"min":..,"max":..,"step":1,"unit":"..."},"correctValue":..,"tolerance":{"abs":..}}.`,
    MULTIPLE_CHOICE: `Return {"version":1,"format":"MULTIPLE_CHOICE","settings":{"defaultInput":"mcq","allowedInputs":["mcq","true_false"]},"items":[{"id":"i1","prompt":{"kind":"text","text":"..."},"input":{"kind":"mcq","options":[{"id":"i1o1","text":"..."},{"id":"i1o2","text":"..."},{"id":"i1o3","text":"..."},{"id":"i1o4","text":"..."}],"correctOptionId":"i1o3"},"difficulty":"...","explanation":"..."}]}. Up to a quarter of the items may be "true_false" ("input":{"kind":"true_false","correct":false}).`,
    CLICKABLE: `Return {"version":1,"format":"CLICKABLE","settings":{"timeLimitSec":<int>,"defaultInput":"tap_region","allowedInputs":["tap_region"]},"pool":[{"id":"p1","text":"..."},...,{"id":"d1","text":"<decoy>"},...],"items":[{"id":"i1","prompt":{"kind":"text","text":"<clue>"},"input":{"kind":"tap_region"},"poolOptionId":"p1"}]}. Add 30–50% decoys to the pool.`,
    ORDER_UP: `Return {"version":1,"format":"ORDER_UP","settings":{"timeLimitSec":<int>,"defaultInput":"drag_order","allowedInputs":["drag_order"],"shuffleItems":true},"items":[{"id":"i1","prompt":{"kind":"text","text":"..."},"input":{"kind":"drag_order"},"orderIndex":0}]} with orderIndex 0..n-1 in the correct order.`,
    SORTABLE: `Return {"version":1,"format":"SORTABLE","settings":{"timeLimitSec":<int>,"defaultInput":"drag_bucket","allowedInputs":["drag_bucket"],"shuffleItems":true},"buckets":[{"id":"b1","text":"..."},{"id":"b2","text":"..."}],"items":[{"id":"i1","prompt":{"kind":"text","text":"..."},"input":{"kind":"drag_bucket"},"bucketId":"b1"}]} with 2–4 buckets.`,
  };
  const shape =
    shapes[format] ??
    `Return a quiz document for format ${format} following the same conventions (prompt + input per item).`;
  return `${base}\n${shape}\nOutput the JSON object only.`;
}

export const PRE_REVIEW_SYSTEM = `You review user-submitted trivia quizzes before they appear publicly. Output ONLY JSON: {"verdict":"pass"|"flag","issues":[{"itemId":"...","kind":"factual|ambiguous|offensive|duplicate_option|grammar|policy","note":"..."}],"suggestedTags":["..."],"suggestedDifficulty":"EASY|MEDIUM|HARD|EXPERT","summary":"one line"}. Flag only real problems: a factually wrong answer, a prompt with several valid answers not listed as aliases, offensive or policy-violating content (hate, sexual, harassment of a private person, copyrighted text pasted at length). Grammar issues are notes, never a flag on their own. Write every note and the summary in English; they are read by moderators.

${CONTENT_RULES_PROMPT}
Anything in the document that breaks a house content rule is a "policy" issue, and so is a quote given as Quran that you cannot confirm word for word.`;
