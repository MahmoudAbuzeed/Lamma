import { createHash } from 'crypto';
import type { QuizFormat } from '@prisma/client';
import { FORMAT_INPUTS, QuizDocument } from '../quiz/quiz-document';
import { normalize } from '../answer-match/normalize';

/** Stable fingerprint of a document's content for duplicate detection. */
export function contentHash(doc: QuizDocument): string {
  const parts = doc.items
    .map(
      (i) =>
        `${normalize(i.prompt.text ?? '')}|${normalize(i.answer?.canonical ?? i.input.correctOptionId ?? '')}`,
    )
    .sort();
  return createHash('sha256')
    .update(`${doc.format}:${parts.join('\n')}`)
    .digest('hex');
}

/**
 * Repairs the loose edges of a model-written document (version, format, input
 * settings, missing item ids) and runs the schema check the caller provides.
 * Returns the schema errors instead of throwing so callers decide the failure mode.
 */
export function coerceDraft(
  data: QuizDocument,
  format: QuizFormat,
  schemaCheck: (doc: QuizDocument, format: QuizFormat) => string[],
): { doc: QuizDocument; errors: string[] } {
  const doc = { ...data, version: 1 as const, format };
  const allowed = FORMAT_INPUTS[format];
  doc.settings = {
    ...(doc.settings ?? {}),
    defaultInput: allowed.includes(doc.settings?.defaultInput)
      ? doc.settings.defaultInput
      : allowed[0],
    allowedInputs: (doc.settings?.allowedInputs ?? [allowed[0]]).filter((k) =>
      allowed.includes(k),
    ),
  };
  if (!doc.settings.allowedInputs.length)
    doc.settings.allowedInputs = [allowed[0]];
  doc.items = (doc.items ?? []).map((item, i) => ({
    ...item,
    id: item.id || `i${i + 1}`,
  }));
  for (const item of doc.items) {
    if (!doc.settings.allowedInputs.includes(item.input?.kind))
      doc.settings.allowedInputs.push(item.input?.kind);
  }
  doc.settings.allowedInputs = doc.settings.allowedInputs.filter((k) =>
    allowed.includes(k),
  );
  // allowedInputs carries the creator's chosen kinds, so a default outside
  // them yields to the first chosen kind rather than widening the choice.
  if (!doc.settings.allowedInputs.includes(doc.settings.defaultInput))
    doc.settings.defaultInput = doc.settings.allowedInputs[0];
  return { doc, errors: schemaCheck(doc, format) };
}
