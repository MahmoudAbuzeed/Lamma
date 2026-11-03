import { useState } from 'react';
import { get, post } from '../api';
import { fmtDate, useLoad } from '../hooks';

interface QueueItem {
  id: string;
  title: string;
  format: string;
  lang: string;
  reviewNotes: unknown;
  publishedVersion: number;
  updatedAt: string;
  author: { id: string; name: string; username: string | null; trustLevel: number };
}

export function Review() {
  const queue = useLoad(() => get<{ items: QueueItem[]; nextCursor: string | null }>('/admin/review-queue'));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const moderate = async (id: string, status: 'LAB' | 'UNLISTED' | 'REMOVED') => {
    const reason = status === 'LAB' ? undefined : prompt('Reason (shown to the creator)') ?? undefined;
    setBusy(id);
    setError(null);
    try {
      await post(`/curation/quizzes/${id}/status`, { status, reason });
      queue.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <h2>Review queue</h2>
      <p className="muted">Quizzes the AI pre-review flagged (or that wait for it). Approve into the Lab, unlist, or remove.</p>
      {error && <div className="error">{error}</div>}
      {queue.error && <div className="error">{queue.error}</div>}
      <table>
        <thead><tr><th>Quiz</th><th>Author</th><th>Review notes</th><th>Updated</th><th>Actions</th></tr></thead>
        <tbody>
          {(queue.data?.items ?? []).map((q) => (
            <tr key={q.id}>
              <td><strong>{q.title}</strong><br /><span className="muted">{q.format} · {q.lang} · v{q.publishedVersion}</span><br /><span className="muted" style={{ fontSize: 11 }}>{q.id}</span></td>
              <td>{q.author.name} {q.author.username && <span className="muted">@{q.author.username}</span>}<br /><span className="muted">trust {q.author.trustLevel}</span></td>
              <td><details><summary>notes</summary><pre>{JSON.stringify(q.reviewNotes, null, 2)}</pre></details></td>
              <td>{fmtDate(q.updatedAt)}</td>
              <td>
                <div className="row" style={{ marginBottom: 0 }}>
                  <button className="btn primary" disabled={busy === q.id} onClick={() => moderate(q.id, 'LAB')}>Approve</button>
                  <button className="btn" disabled={busy === q.id} onClick={() => moderate(q.id, 'UNLISTED')}>Unlist</button>
                  <button className="btn danger" disabled={busy === q.id} onClick={() => moderate(q.id, 'REMOVED')}>Remove</button>
                </div>
              </td>
            </tr>
          ))}
          {queue.data && queue.data.items.length === 0 && <tr><td colSpan={5} className="muted">Nothing waiting.</td></tr>}
        </tbody>
      </table>
    </>
  );
}
