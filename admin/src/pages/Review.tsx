import { useState, type ReactElement } from 'react';
import { get, post, qs } from '../api';
import { fmtDate, usePaged } from '../hooks';
import type { Page } from '../lib/paging';
import { QuizReviewDialog, ReviewNotesView } from '../components/QuizReview';
import { ActionDialog } from '../ui/Dialog';
import { ListFooter } from '../ui/ListFooter';

interface QueueItem {
  id: string;
  title: string;
  format: string;
  lang: string;
  reviewNotes: unknown;
  publishedVersion: number;
  itemCount: number;
  updatedAt: string;
  author: { id: string; name: string; username: string | null; trustLevel: number };
}

type Decision = 'approve' | 'decline' | 'unlist' | 'remove';

const DECISIONS: Record<
  Decision,
  { status: 'LAB' | 'PRIVATE' | 'UNLISTED' | 'REMOVED'; label: string; tone: 'primary' | 'danger'; what: string }
> = {
  approve: {
    status: 'LAB',
    label: 'Approve',
    tone: 'primary',
    what: 'It is listed in the Lab for everyone, and its author is told it was approved.',
  },
  decline: {
    status: 'PRIVATE',
    label: 'Decline',
    tone: 'primary',
    what: 'It goes back to private: its author can still play it in their own rooms, and is told your reason.',
  },
  unlist: {
    status: 'UNLISTED',
    label: 'Unlist',
    tone: 'primary',
    what: 'It is hidden from every list and search, and its author is told your reason.',
  },
  remove: {
    status: 'REMOVED',
    label: 'Remove',
    tone: 'danger',
    what: 'It is removed for everyone, including its author, who is told your reason.',
  },
};

export function Review() {
  const queue = usePaged((cursor) => get<Page<QueueItem>>(`/admin/review-queue${qs({ cursor })}`));
  const [viewing, setViewing] = useState<QueueItem | null>(null);
  const [confirm, setConfirm] = useState<ReactElement | null>(null);

  const decide = (q: { id: string; title: string }, d: Decision) => {
    const spec = DECISIONS[d];
    setConfirm(
      <ActionDialog
        title={
          <>
            {spec.label} <bdi>“{q.title}”</bdi>?
          </>
        }
        message={spec.what}
        confirmLabel={spec.label}
        tone={spec.tone}
        reason={
          d === 'approve'
            ? undefined
            : { label: 'Reason for the author', required: true, hint: 'Sent to the author as the notification text.' }
        }
        onClose={() => setConfirm(null)}
        onConfirm={async (reason) => {
          await post(`/admin/curation/quizzes/${encodeURIComponent(q.id)}/status`, {
            status: spec.status,
            ...(reason && { reason }),
          });
          queue.remove(q.id);
          setViewing(null);
        }}
      />,
    );
  };

  return (
    <>
      <h2>Review queue</h2>
      <p className="muted">
        Players&apos; public quizzes wait here until an admin decides; the AI pre-review only leaves notes. Read the
        questions, then approve into the Lab or decline back to private with a reason. Unlist or remove what breaks the
        rules.
      </p>
      {queue.error && (
        <div className="error" role="alert">
          {queue.error}
        </div>
      )}
      <table>
        <thead>
          <tr>
            <th scope="col">Quiz</th>
            <th scope="col">Author</th>
            <th scope="col">AI pre-review</th>
            <th scope="col">Waiting since</th>
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody>
          {(queue.items ?? []).map((q) => (
            <tr key={q.id}>
              <td dir="auto">
                <strong lang={q.lang}>{q.title}</strong>
                <br />
                <span className="muted">
                  {q.format} · {q.lang} · {q.itemCount} items · v{q.publishedVersion}
                </span>
                <br />
                <span className="muted id">{q.id}</span>
              </td>
              <td dir="auto">
                {q.author.name}{' '}
                {q.author.username && (
                  <span className="muted">
                    @<bdi>{q.author.username}</bdi>
                  </span>
                )}
                <br />
                <span className="muted">trust {q.author.trustLevel}</span>
              </td>
              <td>
                <ReviewNotesView notes={q.reviewNotes} compact />
              </td>
              <td>{fmtDate(q.updatedAt)}</td>
              <td>
                <div className="row" style={{ marginBottom: 0 }}>
                  <button className="btn primary" onClick={() => setViewing(q)}>
                    Read questions
                  </button>
                  <button className="btn" onClick={() => decide(q, 'approve')}>
                    Approve…
                  </button>
                  <button className="btn" onClick={() => decide(q, 'decline')}>
                    Decline…
                  </button>
                </div>
              </td>
            </tr>
          ))}
          {queue.items && queue.items.length === 0 && (
            <tr>
              <td colSpan={5} className="muted">
                Nothing waiting.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <ListFooter
        loading={queue.loading}
        loadingMore={queue.loadingMore}
        hasMore={queue.hasMore}
        count={queue.items?.length ?? 0}
        onLoadMore={queue.loadMore}
      />
      {viewing && (
        <QuizReviewDialog
          quizId={viewing.id}
          fallbackTitle={viewing.title}
          onClose={() => setViewing(null)}
          actions={(quiz) =>
            quiz.status === 'REVIEW' ? (
              <>
                <button type="button" className="btn danger" onClick={() => decide(quiz, 'remove')}>
                  Remove…
                </button>
                <button type="button" className="btn" onClick={() => decide(quiz, 'unlist')}>
                  Unlist…
                </button>
                <button type="button" className="btn" onClick={() => decide(quiz, 'decline')}>
                  Decline…
                </button>
                <button type="button" className="btn primary" onClick={() => decide(quiz, 'approve')}>
                  Approve…
                </button>
              </>
            ) : (
              <span className="muted">Already decided: {quiz.status}</span>
            )
          }
        />
      )}
      {confirm}
    </>
  );
}
