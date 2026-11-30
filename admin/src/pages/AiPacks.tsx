import { useId, useState, type ReactElement } from 'react';
import { get, post, qs } from '../api';
import { fmtDate, usePaged } from '../hooks';
import type { Page } from '../lib/paging';
import { ActionDialog } from '../ui/Dialog';
import { ListFooter } from '../ui/ListFooter';

interface PackItem {
  order: number;
  source: 'CATALOGUE' | 'GENERATED' | 'SHELF';
  played: boolean;
  reaction: string | null;
  quiz: { id: string; title: string; format: string; status: string; isAiGenerated: boolean };
}

interface Pack {
  id: string;
  status: 'PENDING' | 'READY' | 'FAILED' | 'EXPIRED';
  generator: 'AI' | 'RULES';
  lang: string;
  title: string;
  theme: { subcategory: { nameEn: string } | null; category: { nameEn: string } | null };
  items: PackItem[];
  degradedReason: string | null;
  failReason: string | null;
  usage: { calls: number; inputTokens: number; outputTokens: number } | null;
  user: { id: string; name: string; username: string | null };
  generatedQuiz: { id: string; status: string; reviewNotes: unknown } | null;
  createdAt: string;
}

const STATUSES = ['', 'PENDING', 'READY', 'FAILED', 'EXPIRED'];

export function AiPacks() {
  const [status, setStatus] = useState('');
  const statusId = useId();
  const packs = usePaged(
    (cursor) => get<Page<Pack>>(`/admin/ai-packs${qs({ status, cursor })}`),
    [status],
  );
  const [dialog, setDialog] = useState<ReactElement | null>(null);

  const retract = (p: Pack) =>
    setDialog(
      <ActionDialog
        title={
          <>
            Retract <bdi>“{p.title}”</bdi>?
          </>
        }
        message="The pack expires and its generated quiz is removed for everyone. This cannot be undone."
        confirmLabel="Retract"
        tone="danger"
        onClose={() => setDialog(null)}
        onConfirm={async () => {
          await post(`/admin/ai-packs/${encodeURIComponent(p.id)}/retract`);
          if (status && status !== 'EXPIRED') packs.remove(p.id);
          else
            packs.update(p.id, (row) => ({
              ...row,
              status: 'EXPIRED',
              items: row.items.filter((i) => i.quiz.id !== row.generatedQuiz?.id),
              generatedQuiz: row.generatedQuiz && { ...row.generatedQuiz, status: 'REMOVED' },
            }));
        }}
      />,
    );

  return (
    <>
      <h2>AI packs</h2>
      <p className="muted">
        Bundles the AI (or the rules fallback) built for players. Generated quizzes stay unlisted and reachable only
        through their pack; retracting removes the generated quiz.
      </p>
      <div className="row">
        <label htmlFor={statusId}>Status</label>
        <select id={statusId} value={status} onChange={(e) => setStatus(e.target.value)}>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s || 'all'}
            </option>
          ))}
        </select>
      </div>
      {packs.error && (
        <div className="error" role="alert">
          {packs.error}
        </div>
      )}
      <table>
        <thead>
          <tr>
            <th scope="col">Pack</th>
            <th scope="col">User</th>
            <th scope="col">Items</th>
            <th scope="col">Model usage</th>
            <th scope="col">Created</th>
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody>
          {(packs.items ?? []).map((p) => (
            <tr key={p.id}>
              <td dir="auto">
                <strong lang={p.lang}>{p.title}</strong>
                <br />
                <span className="muted">
                  {p.status} · {p.generator} · {p.lang} · {p.theme.category?.nameEn ?? '—'} /{' '}
                  {p.theme.subcategory?.nameEn ?? '—'}
                </span>
                {p.degradedReason && (
                  <>
                    <br />
                    <span className="muted">degraded: {p.degradedReason}</span>
                  </>
                )}
                {p.failReason && (
                  <>
                    <br />
                    <span className="muted">failed: {p.failReason}</span>
                  </>
                )}
                <br />
                <span className="muted id">{p.id}</span>
              </td>
              <td dir="auto">
                {p.user.name}{' '}
                {p.user.username && (
                  <span className="muted">
                    @<bdi>{p.user.username}</bdi>
                  </span>
                )}
              </td>
              <td>
                {p.items.map((i) => (
                  <div key={i.quiz.id}>
                    <span className="muted">{i.source}</span> <bdi>{i.quiz.title}</bdi>
                    {i.played ? ' ✓' : ''}
                    {i.reaction ? ` (${i.reaction})` : ''}
                  </div>
                ))}
                {p.generatedQuiz && (
                  <details>
                    <summary>verifier notes ({p.generatedQuiz.status})</summary>
                    <pre>{JSON.stringify(p.generatedQuiz.reviewNotes, null, 2)}</pre>
                  </details>
                )}
              </td>
              <td>{p.usage ? `${p.usage.calls} calls · ${p.usage.inputTokens}/${p.usage.outputTokens} tok` : '—'}</td>
              <td>{fmtDate(p.createdAt)}</td>
              <td>
                <button className="btn danger" disabled={p.status === 'EXPIRED'} onClick={() => retract(p)}>
                  Retract…
                </button>
              </td>
            </tr>
          ))}
          {packs.items && packs.items.length === 0 && (
            <tr>
              <td colSpan={6} className="muted">
                No packs{status ? ` with status ${status}` : ''}.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <ListFooter
        loading={packs.loading}
        loadingMore={packs.loadingMore}
        hasMore={packs.hasMore}
        count={packs.items?.length ?? 0}
        onLoadMore={packs.loadMore}
      />
      {dialog}
    </>
  );
}
