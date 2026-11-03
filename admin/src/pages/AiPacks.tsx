import { useState } from 'react';
import { get, post } from '../api';
import { fmtDate, useLoad } from '../hooks';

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
  const packs = useLoad(
    () => get<{ items: Pack[]; nextCursor: string | null }>(`/admin/ai-packs${status ? `?status=${status}` : ''}`),
    [status],
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const retract = async (id: string) => {
    if (!confirm('Retract this pack? Its generated quiz is removed for everyone.')) return;
    setBusy(id);
    setError(null);
    try {
      await post(`/admin/ai-packs/${id}/retract`);
      packs.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <h2>AI packs</h2>
      <p className="muted">
        Bundles the AI (or the rules fallback) built for players. Generated quizzes stay unlisted and reachable only
        through their pack; retracting removes the generated quiz.
      </p>
      <div className="row">
        <label>
          Status{' '}
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            {STATUSES.map((s) => (
              <option key={s} value={s}>{s || 'all'}</option>
            ))}
          </select>
        </label>
      </div>
      {error && <div className="error">{error}</div>}
      {packs.error && <div className="error">{packs.error}</div>}
      <table>
        <thead><tr><th>Pack</th><th>User</th><th>Items</th><th>Model usage</th><th>Created</th><th>Actions</th></tr></thead>
        <tbody>
          {(packs.data?.items ?? []).map((p) => (
            <tr key={p.id}>
              <td>
                <strong>{p.title}</strong>
                <br />
                <span className="muted">
                  {p.status} · {p.generator} · {p.lang} · {p.theme.category?.nameEn ?? '—'} / {p.theme.subcategory?.nameEn ?? '—'}
                </span>
                {p.degradedReason && <><br /><span className="muted">degraded: {p.degradedReason}</span></>}
                {p.failReason && <><br /><span className="muted">failed: {p.failReason}</span></>}
                <br /><span className="muted" style={{ fontSize: 11 }}>{p.id}</span>
              </td>
              <td>{p.user.name} {p.user.username && <span className="muted">@{p.user.username}</span>}</td>
              <td>
                {p.items.map((i) => (
                  <div key={i.quiz.id}>
                    <span className="muted">{i.source}</span> {i.quiz.title}{i.played ? ' ✓' : ''}{i.reaction ? ` (${i.reaction})` : ''}
                  </div>
                ))}
                {p.generatedQuiz && (
                  <details><summary>verifier notes ({p.generatedQuiz.status})</summary><pre>{JSON.stringify(p.generatedQuiz.reviewNotes, null, 2)}</pre></details>
                )}
              </td>
              <td>{p.usage ? `${p.usage.calls} calls · ${p.usage.inputTokens}/${p.usage.outputTokens} tok` : '—'}</td>
              <td>{fmtDate(p.createdAt)}</td>
              <td>
                <button className="btn danger" disabled={busy === p.id || p.status === 'EXPIRED'} onClick={() => retract(p.id)}>Retract</button>
              </td>
            </tr>
          ))}
          {packs.data && packs.data.items.length === 0 && <tr><td colSpan={6} className="muted">No packs yet.</td></tr>}
        </tbody>
      </table>
    </>
  );
}
