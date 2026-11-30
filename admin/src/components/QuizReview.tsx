import { type ReactNode } from 'react';
import { API, get } from '../api';
import { fmtDate, useLoad } from '../hooks';
import { Dialog } from '../ui/Dialog';
import { QuizDocView, type QuizDoc } from './QuizDocView';

interface Author {
  id: string;
  name: string;
  username: string | null;
  trustLevel: number;
}

export interface ReviewDetail {
  id: string;
  title: string;
  description: string | null;
  format: string;
  lang: string;
  status: string;
  reviewNotes: unknown;
  publishedVersion: number;
  itemCount: number;
  coverMediaId: string | null;
  updatedAt: string;
  author: Author;
  doc: QuizDoc | null;
}

interface Notes {
  verdict?: 'pass' | 'flag';
  reviewedAt?: string;
  duplicateOf?: { id: string; title: string };
  aiError?: string;
  ai?: { verdict?: string; summary?: string; issues?: unknown[]; suggestedTags?: string[]; suggestedDifficulty?: string };
}

const issueText = (issue: unknown): string => {
  if (typeof issue === 'string') return issue;
  if (issue && typeof issue === 'object') {
    const o = issue as Record<string, unknown>;
    const text = o.message ?? o.issue ?? o.text ?? o.problem ?? o.description;
    if (typeof text === 'string') return o.itemId ? `${String(o.itemId)}: ${text}` : text;
  }
  return JSON.stringify(issue);
};

/** The AI pre-review's notes: a verdict pill and what it found, with the raw JSON behind a toggle. */
export function ReviewNotesView({ notes, compact = false }: { notes: unknown; compact?: boolean }) {
  if (!notes || typeof notes !== 'object') return <span className="pill">no AI review yet</span>;
  const n = notes as Notes;
  const issues = n.ai?.issues ?? [];
  return (
    <div>
      <span className={`pill ${n.verdict === 'flag' ? 'warn' : n.verdict === 'pass' ? 'on' : ''}`}>
        AI {n.verdict ?? 'unknown'}
      </span>
      {n.duplicateOf && (
        <div>
          <span className="muted">Duplicate of </span>
          <bdi>{n.duplicateOf.title}</bdi>
        </div>
      )}
      {n.aiError && <div className="muted">AI review failed: {n.aiError}</div>}
      {n.ai?.summary && (
        <div dir="auto" className={compact ? 'clamp' : undefined}>
          {n.ai.summary}
        </div>
      )}
      {!compact && issues.length > 0 && (
        <ul className="issues">
          {issues.map((issue, i) => (
            <li key={i} dir="auto">
              {issueText(issue)}
            </li>
          ))}
        </ul>
      )}
      {compact && issues.length > 0 && <div className="muted">{issues.length} issue(s)</div>}
      <details>
        <summary>raw notes</summary>
        <pre>{JSON.stringify(notes, null, 2)}</pre>
      </details>
    </div>
  );
}

/**
 * The quiz as the admins read it before deciding: the published document with its answers. The
 * route is named for the review queue but serves any quiz that is not removed, so reports use it too.
 */
export function QuizReviewDialog({
  quizId,
  fallbackTitle,
  onClose,
  actions,
}: {
  quizId: string;
  fallbackTitle: string;
  onClose: () => void;
  actions?: (quiz: ReviewDetail) => ReactNode;
}) {
  const detail = useLoad(() => get<ReviewDetail>(`/admin/review-queue/${encodeURIComponent(quizId)}`), [quizId]);
  const q = detail.data;
  return (
    <Dialog title={<bdi>{q?.title ?? fallbackTitle}</bdi>} onClose={onClose} wide>
      {detail.loading && !q && (
        <p className="muted" role="status">
          Loading the quiz…
        </p>
      )}
      {detail.error && (
        <div className="error" role="alert">
          {detail.error}
        </div>
      )}
      {q && (
        <div className="review-body">
          <div className="review-head">
            {q.coverMediaId && (
              <img className="cover" src={`${API}/media/${encodeURIComponent(q.coverMediaId)}/cover`} alt="Cover" />
            )}
            <div>
              {q.description && (
                <p dir="auto" lang={q.lang}>
                  {q.description}
                </p>
              )}
              <p className="muted">
                {q.status} · {q.format} · {q.lang} · v{q.publishedVersion} · {q.itemCount} items · updated{' '}
                {fmtDate(q.updatedAt)}
              </p>
              <p>
                by <bdi>{q.author.name}</bdi>
                {q.author.username && (
                  <span className="muted">
                    {' '}
                    @<bdi>{q.author.username}</bdi>
                  </span>
                )}{' '}
                <span className="muted">· trust {q.author.trustLevel}</span>
              </p>
              <ReviewNotesView notes={q.reviewNotes} />
            </div>
          </div>
          {q.doc ? (
            <QuizDocView doc={q.doc} lang={q.lang} />
          ) : (
            <p className="muted">This quiz has no published document.</p>
          )}
        </div>
      )}
      <div className="dialog-actions sticky">
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
        {q && actions?.(q)}
      </div>
    </Dialog>
  );
}
