import { useState } from 'react';
import { get, patch, post } from '../api';
import { fmtDate, useLoad } from '../hooks';

interface User {
  id: string;
  email: string | null;
  name: string;
  username: string | null;
  country: string | null;
  locale: string;
  isAdmin: boolean;
  isGuest: boolean;
  isBanned: boolean;
  banReason: string | null;
  trustLevel: number;
  xp: number;
  lastLoginAt: string | null;
  createdAt: string;
  subscription: { planSlug: string; status: string; currentPeriodEnd: string | null } | null;
}

export function Users() {
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const list = useLoad(
    () => get<{ items: User[]; nextCursor: string | null }>(`/admin/users?search=${encodeURIComponent(q)}`),
    [q],
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const act = async (id: string, fn: () => Promise<unknown>) => {
    setBusy(id);
    setError(null);
    try {
      await fn();
      list.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <h2>Users</h2>
      <form className="row" onSubmit={(e) => { e.preventDefault(); setQ(search); }}>
        <input placeholder="email, name or username" value={search} onChange={(e) => setSearch(e.target.value)} />
        <button className="btn primary">Search</button>
      </form>
      {error && <div className="error">{error}</div>}
      {list.error && <div className="error">{list.error}</div>}
      <table>
        <thead>
          <tr><th>User</th><th>Plan</th><th>Trust</th><th>XP</th><th>Last login</th><th>Flags</th><th>Actions</th></tr>
        </thead>
        <tbody>
          {(list.data?.items ?? []).map((u) => (
            <tr key={u.id}>
              <td>
                <strong>{u.name}</strong> {u.username && <span className="muted">@{u.username}</span>}
                <br /><span className="muted">{u.email ?? (u.isGuest ? 'guest' : '')} · {u.country ?? '—'} · {u.locale}</span>
                <br /><span className="muted" style={{ fontSize: 11 }}>{u.id}</span>
              </td>
              <td>{u.subscription ? `${u.subscription.planSlug} (${u.subscription.status})` : 'free'}
                {u.subscription?.currentPeriodEnd && <><br /><span className="muted">until {fmtDate(u.subscription.currentPeriodEnd)}</span></>}
              </td>
              <td>{u.trustLevel}</td>
              <td>{u.xp}</td>
              <td>{fmtDate(u.lastLoginAt)}</td>
              <td>
                {u.isAdmin && <span className="pill on">admin</span>}{' '}
                {u.isBanned && <span className="pill" title={u.banReason ?? ''} style={{ color: 'var(--danger)' }}>banned</span>}
              </td>
              <td>
                <div className="row" style={{ marginBottom: 0 }}>
                  <button className="btn" disabled={busy === u.id}
                    onClick={() => act(u.id, () => patch(`/admin/users/${u.id}`, { trustLevel: u.trustLevel + 1 }))}>
                    Trust +1
                  </button>
                  <button className="btn" disabled={busy === u.id}
                    onClick={() => { const days = Number(prompt('Grant Pro days', '7')); if (days > 0) void act(u.id, () => post(`/admin/billing/users/${u.id}/grant-days`, { days, reason: 'admin console' })); }}>
                    Grant Pro
                  </button>
                  {u.isBanned ? (
                    <button className="btn" disabled={busy === u.id}
                      onClick={() => act(u.id, () => patch(`/admin/users/${u.id}`, { isBanned: false }))}>Unban</button>
                  ) : (
                    <button className="btn danger" disabled={busy === u.id}
                      onClick={() => { const reason = prompt('Ban reason'); if (reason !== null) void act(u.id, () => patch(`/admin/users/${u.id}`, { isBanned: true, banReason: reason })); }}>Ban</button>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {list.loading && <p className="muted">Loading…</p>}
    </>
  );
}
