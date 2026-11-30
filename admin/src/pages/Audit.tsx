import { useId, useState } from 'react';
import { get, qs } from '../api';
import { AUDIT_ACTION_GROUPS } from '../auditActions';
import { fmtDate, usePaged } from '../hooks';
import type { Page } from '../lib/paging';
import { ListFooter } from '../ui/ListFooter';
import { useUserLabels, type UserLabel } from '../userLabels';

interface Entry {
  id: string;
  userId: string | null;
  /** Not sent by the API today; used as soon as it is. */
  user?: { name: string; email: string | null; username?: string | null } | null;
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
  const actionId = useId();
  const userIdId = useId();
  const log = usePaged(
    (cursor) => get<Page<Entry>>(`/admin/audit${qs({ action: q.action, userId: q.userId, cursor })}`),
    [q],
  );
  const items = log.items ?? [];
  const labels = useUserLabels(
    items.flatMap((e) => [e.user ? null : e.userId, e.resource === 'user' ? e.resourceId : null]),
  );
  const filterBy = (id: string) => {
    setUserId(id);
    setQ((cur) => ({ ...cur, userId: id }));
  };
  const who = (id: string | null, known?: Entry['user']) => {
    if (!id) return <span className="muted">—</span>;
    const label: UserLabel | null | undefined = known
      ? { name: known.name, email: known.email, username: known.username ?? null }
      : labels.get(id);
    return (
      <>
        {label ? (
          <>
            {label.name}
            {label.email && (
              <>
                <br />
                <span className="muted">{label.email}</span>
              </>
            )}
          </>
        ) : label === null ? (
          <span className="muted">unknown user</span>
        ) : (
          <span className="muted">…</span>
        )}
        <br />
        <button
          type="button"
          className="linklike id"
          title="Show only this user's entries"
          onClick={() => filterBy(id)}
        >
          {id}
        </button>
      </>
    );
  };

  return (
    <>
      <h2>Audit log</h2>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          setQ({ action, userId: userId.trim() });
        }}
      >
        <label htmlFor={actionId}>Action</label>
        <select
          id={actionId}
          value={action}
          onChange={(e) => {
            setAction(e.target.value);
            setQ({ action: e.target.value, userId: userId.trim() });
          }}
        >
          <option value="">All actions</option>
          {AUDIT_ACTION_GROUPS.map((g) => (
            <optgroup key={g.label} label={g.label}>
              <option value={g.prefix}>All {g.prefix}* actions</option>
              {g.actions.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <label htmlFor={userIdId}>User id</label>
        <input
          id={userIdId}
          placeholder="any user"
          value={userId}
          spellCheck={false}
          onChange={(e) => setUserId(e.target.value)}
        />
        <button className="btn primary">Filter</button>
        {(q.action || q.userId) && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              setAction('');
              setUserId('');
              setQ({ action: '', userId: '' });
            }}
          >
            Clear
          </button>
        )}
      </form>
      {log.error && (
        <div className="error" role="alert">
          {log.error}
        </div>
      )}
      <table>
        <thead>
          <tr>
            <th scope="col">When</th>
            <th scope="col">Action</th>
            <th scope="col">Resource</th>
            <th scope="col">User</th>
            <th scope="col">IP</th>
            <th scope="col">Metadata</th>
          </tr>
        </thead>
        <tbody>
          {items.map((e) => (
            <tr key={e.id}>
              <td>{fmtDate(e.createdAt)}</td>
              <td>
                <code>{e.action}</code>
              </td>
              <td>
                {e.resource ?? '—'}
                <br />
                {e.resource === 'user' && e.resourceId ? (
                  who(e.resourceId)
                ) : (
                  <span className="muted id">{e.resourceId}</span>
                )}
              </td>
              <td>{who(e.userId, e.user)}</td>
              <td>{e.ipAddress ?? '—'}</td>
              <td>
                {e.metadata ? (
                  <details>
                    <summary>json</summary>
                    <pre>{JSON.stringify(e.metadata, null, 2)}</pre>
                  </details>
                ) : (
                  '—'
                )}
              </td>
            </tr>
          ))}
          {log.items && log.items.length === 0 && (
            <tr>
              <td colSpan={6} className="muted">
                No entries match.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <ListFooter
        loading={log.loading}
        loadingMore={log.loadingMore}
        hasMore={log.hasMore}
        count={items.length}
        onLoadMore={log.loadMore}
      />
    </>
  );
}
