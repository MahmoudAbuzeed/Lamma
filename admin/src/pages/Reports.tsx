import { useState } from 'react';
import { get, post } from '../api';
import { fmtDate, useLoad } from '../hooks';

interface Report {
  id: string;
  targetType: string;
  targetId: string;
  reason: string;
  details: string | null;
  status: string;
  aiVerdict: unknown;
  createdAt: string;
  reporter?: { id: string; name: string; username: string | null };
}
type Action = 'dismiss' | 'unlist' | 'remove' | 'ban_user' | 'delete_comment';

export function Reports() {
  const [status, setStatus] = useState<'OPEN' | 'ACTIONED' | 'DISMISSED'>('OPEN');
  const reports = useLoad(() => get<{ items: Report[]; nextCursor: string | null }>(`/curation/reports?status=${status}`), [status]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const resolve = async (id: string, action: Action) => {
    if (action !== 'dismiss' && !confirm(`Apply "${action}"?`)) return;
    setBusy(id);
    setError(null);
    try {
      await post(`/curation/reports/${id}/resolve`, { action, note: 'admin console' });
      reports.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <div className="row">
        <h2 style={{ margin: 0 }}>Reports</h2>
        <select value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
          <option>OPEN</option><option>ACTIONED</option><option>DISMISSED</option>
        </select>
      </div>
      {error && <div className="error">{error}</div>}
      {reports.error && <div className="error">{reports.error}</div>}
      <table>
        <thead><tr><th>Target</th><th>Reason</th><th>AI verdict</th><th>Reported</th><th>Actions</th></tr></thead>
        <tbody>
          {(reports.data?.items ?? []).map((r) => (
            <tr key={r.id}>
              <td><span className="pill">{r.targetType}</span><br /><span className="muted" style={{ fontSize: 11 }}>{r.targetId}</span></td>
              <td><strong>{r.reason}</strong>{r.details && <><br /><span className="muted">{r.details}</span></>}
                {r.reporter && <><br /><span className="muted">by {r.reporter.name}</span></>}</td>
              <td><details><summary>verdict</summary><pre>{JSON.stringify(r.aiVerdict, null, 2)}</pre></details></td>
              <td>{fmtDate(r.createdAt)}</td>
              <td>
                {r.status === 'OPEN' ? (
                  <div className="row" style={{ marginBottom: 0 }}>
                    <button className="btn" disabled={busy === r.id} onClick={() => resolve(r.id, 'dismiss')}>Dismiss</button>
                    {r.targetType === 'QUIZ' && <>
                      <button className="btn" disabled={busy === r.id} onClick={() => resolve(r.id, 'unlist')}>Unlist</button>
                      <button className="btn danger" disabled={busy === r.id} onClick={() => resolve(r.id, 'remove')}>Remove</button>
                    </>}
                    {r.targetType === 'COMMENT' && <button className="btn danger" disabled={busy === r.id} onClick={() => resolve(r.id, 'delete_comment')}>Delete comment</button>}
                    <button className="btn danger" disabled={busy === r.id} onClick={() => resolve(r.id, 'ban_user')}>Ban user</button>
                  </div>
                ) : <span className="pill">{r.status}</span>}
              </td>
            </tr>
          ))}
          {reports.data && reports.data.items.length === 0 && <tr><td colSpan={5} className="muted">No {status.toLowerCase()} reports.</td></tr>}
        </tbody>
      </table>
    </>
  );
}
