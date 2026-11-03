import { useState } from 'react';
import { get } from '../api';
import { fmtDate, useLoad } from '../hooks';

interface Entry {
  id: string;
  userId: string | null;
  action: string;
  resource: string | null;
  resourceId: string | null;
  metadata: unknown;
  ipAddress: string | null;
  createdAt: string;
}

export function Audit() {
  const [action, setAction] = useState('');
  const [userId, setUserId] = useState('');
  const [q, setQ] = useState({ action: '', userId: '' });
  const log = useLoad(
    () => get<{ items: Entry[]; nextCursor: string | null }>(`/admin/audit?action=${encodeURIComponent(q.action)}&userId=${encodeURIComponent(q.userId)}`),
    [q],
  );
  return (
    <>
      <h2>Audit log</h2>
      <form className="row" onSubmit={(e) => { e.preventDefault(); setQ({ action, userId }); }}>
        <input placeholder="action (e.g. quiz.alias_added)" value={action} onChange={(e) => setAction(e.target.value)} />
        <input placeholder="user id" value={userId} onChange={(e) => setUserId(e.target.value)} />
        <button className="btn primary">Filter</button>
      </form>
      {log.error && <div className="error">{log.error}</div>}
      <table>
        <thead><tr><th>When</th><th>Action</th><th>Resource</th><th>User</th><th>IP</th><th>Metadata</th></tr></thead>
        <tbody>
          {(log.data?.items ?? []).map((e) => (
            <tr key={e.id}>
              <td>{fmtDate(e.createdAt)}</td>
              <td><code>{e.action}</code></td>
              <td>{e.resource}<br /><span className="muted" style={{ fontSize: 11 }}>{e.resourceId}</span></td>
              <td><span className="muted" style={{ fontSize: 11 }}>{e.userId ?? '—'}</span></td>
              <td>{e.ipAddress ?? '—'}</td>
              <td>{e.metadata ? <details><summary>json</summary><pre>{JSON.stringify(e.metadata, null, 2)}</pre></details> : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
