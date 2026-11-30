import { useId, useState, type ReactElement } from 'react';
import { get, patch, post, qs } from '../api';
import { fmtDate, usePaged } from '../hooks';
import type { Page } from '../lib/paging';
import { ActionDialog, FormDialog } from '../ui/Dialog';
import { ListFooter } from '../ui/ListFooter';

interface Subscription {
  planSlug: string;
  status: string;
  currentPeriodEnd: string | null;
}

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
  subscription: Subscription | null;
}

type UserPatch = Pick<User, 'id' | 'isAdmin' | 'trustLevel' | 'isBanned' | 'banReason'>;

/** What each trust level opens (daily AI drafts, monthly publishes and packs grow with it). */
const TRUST_LEVELS: Array<[number, string]> = [
  [0, 'New: the lowest publish and AI limits'],
  [1, 'Trusted: higher publish and AI limits'],
  [2, 'Curator level (set when assigned a subcategory)'],
  [3, 'Editor level (set when assigned a category)'],
];

export function Users() {
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const list = usePaged(
    (cursor) => get<Page<User>>(`/admin/users${qs({ search: q, cursor })}`),
    [q],
  );
  const [dialog, setDialog] = useState<ReactElement | null>(null);
  const close = () => setDialog(null);

  const applyPatch = (u: UserPatch) => list.update(u.id, u);

  const openTrust = (u: User) => setDialog(<TrustDialog user={u} onClose={close} onSaved={applyPatch} />);

  const openGrant = (u: User) =>
    setDialog(
      <GrantProDialog
        user={u}
        onClose={close}
        onGranted={async () => {
          const fresh = await get<{ subscription: Subscription | null }>(`/admin/users/${u.id}`);
          list.update(u.id, { subscription: fresh.subscription });
        }}
      />,
    );

  const openBan = (u: User) =>
    setDialog(
      <ActionDialog
        title={<>Ban <bdi>{u.name}</bdi>?</>}
        message="Every request from this account is refused until it is unbanned."
        confirmLabel="Ban"
        tone="danger"
        reason={{ label: 'Ban reason', required: true, hint: 'Shown to the player, and kept in the audit log.' }}
        onClose={close}
        onConfirm={async (reason) => {
          applyPatch(await patch<UserPatch>(`/admin/users/${u.id}`, { isBanned: true, banReason: reason }));
        }}
      />,
    );

  const openUnban = (u: User) =>
    setDialog(
      <ActionDialog
        title={<>Unban <bdi>{u.name}</bdi>?</>}
        message={
          <>
            They can sign in and play again.
            {u.banReason && (
              <>
                <br />
                <span className="muted">Banned for: </span>
                <bdi>{u.banReason}</bdi>
              </>
            )}
          </>
        }
        confirmLabel="Unban"
        onClose={close}
        onConfirm={async () => {
          applyPatch(await patch<UserPatch>(`/admin/users/${u.id}`, { isBanned: false }));
        }}
      />,
    );

  return (
    <>
      <h2>Users</h2>
      <form
        className="row"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setQ(search.trim());
        }}
      >
        <label className="sr-only" htmlFor="user-search">
          Search users
        </label>
        <input
          id="user-search"
          type="search"
          dir="auto"
          placeholder="email, name or username"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <button className="btn primary">Search</button>
      </form>
      {list.error && (
        <div className="error" role="alert">
          {list.error}
        </div>
      )}
      <table>
        <thead>
          <tr>
            <th scope="col">User</th>
            <th scope="col">Plan</th>
            <th scope="col" className="num">Trust</th>
            <th scope="col" className="num">XP</th>
            <th scope="col">Last login</th>
            <th scope="col">Flags</th>
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody>
          {(list.items ?? []).map((u) => (
            <tr key={u.id}>
              <td dir="auto">
                <strong>{u.name}</strong> {u.username && <span className="muted">@<bdi>{u.username}</bdi></span>}
                <br />
                <span className="muted">
                  {u.email ?? (u.isGuest ? 'guest' : '')} · {u.country ?? '—'} · {u.locale}
                </span>
                <br />
                <span className="muted id">{u.id}</span>
              </td>
              <td>
                {u.subscription ? `${u.subscription.planSlug} (${u.subscription.status})` : 'free'}
                {u.subscription?.currentPeriodEnd && (
                  <>
                    <br />
                    <span className="muted">until {fmtDate(u.subscription.currentPeriodEnd)}</span>
                  </>
                )}
              </td>
              <td className="num">{u.trustLevel}</td>
              <td className="num">{u.xp}</td>
              <td>{fmtDate(u.lastLoginAt)}</td>
              <td>
                {u.isAdmin && <span className="pill on">admin</span>}{' '}
                {u.isBanned && (
                  <>
                    <span className="pill bad">banned</span>
                    {u.banReason && (
                      <>
                        <br />
                        <span className="muted">{u.banReason}</span>
                      </>
                    )}
                  </>
                )}
              </td>
              <td>
                <div className="row" style={{ marginBottom: 0 }}>
                  <button className="btn" onClick={() => openTrust(u)}>
                    Trust…
                  </button>
                  <button className="btn" onClick={() => openGrant(u)}>
                    Grant Pro…
                  </button>
                  {u.isBanned ? (
                    <button className="btn" onClick={() => openUnban(u)}>
                      Unban…
                    </button>
                  ) : (
                    <button className="btn danger" onClick={() => openBan(u)}>
                      Ban…
                    </button>
                  )}
                </div>
              </td>
            </tr>
          ))}
          {list.items && list.items.length === 0 && (
            <tr>
              <td colSpan={7} className="muted">
                No users match.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <ListFooter
        loading={list.loading}
        loadingMore={list.loadingMore}
        hasMore={list.hasMore}
        count={list.items?.length ?? 0}
        onLoadMore={list.loadMore}
      />
      {dialog}
    </>
  );
}

function TrustDialog({ user, onClose, onSaved }: { user: User; onClose: () => void; onSaved: (u: UserPatch) => void }) {
  const [level, setLevel] = useState(user.trustLevel);
  const id = useId();
  return (
    <FormDialog
      title={<>Trust level for <bdi>{user.name}</bdi></>}
      confirmLabel={level === user.trustLevel ? 'No change' : `Set to ${level}`}
      onClose={onClose}
      onSubmit={async () => {
        if (level === user.trustLevel) return;
        onSaved(await patch<UserPatch>(`/admin/users/${user.id}`, { trustLevel: level }));
      }}
    >
      <p className="dialog-message">
        Now at level {user.trustLevel}. Pick any level to raise or lower it; it can be changed back here later.
      </p>
      <fieldset className="field">
        <legend>Trust level</legend>
        {TRUST_LEVELS.map(([n, label]) => (
          <label key={n} className="radio">
            <input type="radio" name={id} value={n} checked={level === n} onChange={() => setLevel(n)} /> {n} ·{' '}
            {label}
            {n === user.trustLevel && <span className="muted"> (current)</span>}
          </label>
        ))}
      </fieldset>
    </FormDialog>
  );
}

function GrantProDialog({
  user,
  onClose,
  onGranted,
}: {
  user: User;
  onClose: () => void;
  onGranted: () => Promise<void>;
}) {
  const [days, setDays] = useState('7');
  const [reason, setReason] = useState('');
  const daysId = useId();
  const reasonId = useId();
  return (
    <FormDialog
      title={<>Grant Pro days to <bdi>{user.name}</bdi></>}
      confirmLabel="Grant"
      onClose={onClose}
      onSubmit={async () => {
        const n = Number(days);
        if (!Number.isInteger(n) || n < 1 || n > 365) throw new Error('Days must be a whole number from 1 to 365.');
        if (!reason.trim()) throw new Error('A reason is required.');
        await post(`/admin/billing/users/${user.id}/grant-days`, { days: n, reason: reason.trim() });
        await onGranted();
      }}
    >
      <p className="dialog-message">
        Days stack on any access the user already has. A grant cannot be taken back from the console.
      </p>
      <div className="field">
        <label htmlFor={daysId}>Days (1 to 365)</label>
        <input
          id={daysId}
          type="number"
          inputMode="numeric"
          min={1}
          max={365}
          step={1}
          required
          value={days}
          onChange={(e) => setDays(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor={reasonId}>Reason</label>
        <textarea
          id={reasonId}
          dir="auto"
          rows={2}
          maxLength={300}
          required
          value={reason}
          placeholder="e.g. support case, tester, competition prize"
          onChange={(e) => setReason(e.target.value)}
        />
      </div>
    </FormDialog>
  );
}
