import type { QuizFormat } from '@prisma/client';
import type { QuizDocument } from './quiz-document';

/** Seconds a play takes: the document's time limit, else per item with a 30 s floor. */
export function estimateSeconds(doc: QuizDocument): number {
  if (doc.settings.timeLimitSec) return doc.settings.timeLimitSec;
  const perItem: Partial<Record<QuizFormat, number>> = {
    GRID: 25,
    ORDER_UP: 20,
    SORTABLE: 15,
    MAP: 12,
  };
  return Math.max(30, doc.items.length * (perItem[doc.format] ?? 10));
}
