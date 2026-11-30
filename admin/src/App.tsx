import { useCallback, useEffect, useState } from 'react';
import { ApiError, get, getToken, onSessionEnded, post, setSession, signOut } from './api';
import { Overview } from './pages/Overview';
import { Users } from './pages/Users';
import { Flags } from './pages/Flags';
import { Review } from './pages/Review';
import { Reports } from './pages/Reports';
import { Audit } from './pages/Audit';
import { AiPacks } from './pages/AiPacks';

type Page = 'overview' | 'users' | 'flags' | 'review' | 'reports' | 'packs' | 'audit';
const PAGES: Array<[Page, string]> = [
  ['overview', 'Overview'],
  ['users', 'Users'],
  ['flags', 'Feature flags'],
  ['review', 'Review queue'],
  ['reports', 'Reports'],
  ['packs', 'AI packs'],
  ['audit', 'Audit log'],
];

interface Me {
  id: string;
  email: string | null;
  name: string;
  isAdmin: boolean;
}

const ENDED_NOTICE = {
  expired: 'Your session has ended. Sign in again to continue.',
  not_admin: 'This account no longer has admin access.',
} as const;

export function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [checking, setChecking] = useState(!!getToken());
  const [checkError, setCheckError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [page, setPage] = useState<Page>('overview');

  useEffect(
    () =>
      onSessionEnded((reason) => {
        setMe(null);
        setChecking(false);
        setNotice(ENDED_NOTICE[reason]);
      }),
    [],
  );

  const check = useCallback(() => {
    if (!getToken()) return;
    setChecking(true);
    setCheckError(null);
    get<Me>('/auth/me')
      .then((u) => {
        if (u.isAdmin) setMe(u);
        else {
          void signOut();
          setNotice(ENDED_NOTICE.not_admin);
        }
      })
      .catch((e: ApiError) => {
        // A 401 already ended the session; anything else (the API down, a proxy error) keeps the
        // token so a retry can pick it up again.
        if (e.statusCode !== 401) setCheckError(e.message);
      })
      .finally(() => setChecking(false));
  }, []);

  useEffect(check, [check]);

  if (checking) return <main className="login" role="status">Checking session…</main>;
  if (checkError && getToken()) {
    return (
      <main className="login">
        <h2>Lamma Admin</h2>
        <div className="error" role="alert">Could not check the session: {checkError}</div>
        <div className="row">
          <button className="btn primary" onClick={check}>Try again</button>
          <button
            className="btn"
            onClick={() => {
              void signOut();
              setCheckError(null);
            }}
          >
            Sign out
          </button>
        </div>
      </main>
    );
  }
  if (!me)
    return (
      <Login
        notice={notice}
        onLogin={(u) => {
          setNotice(null);
          setMe(u);
        }}
      />
    );

  return (
    <div className="shell">
      <nav aria-label="Admin sections">
        <h1>Lamma Admin</h1>
        {PAGES.map(([key, label]) => (
          <button
            key={key}
            className={page === key ? 'active' : ''}
            aria-current={page === key ? 'page' : undefined}
            onClick={() => setPage(key)}
          >
            {label}
          </button>
        ))}
        <div className="who">
          <bdi>{me.email ?? me.name}</bdi>
          <br />
          <button
            type="button"
            className="linklike"
            onClick={() => {
              void signOut();
              setMe(null);
              setNotice(null);
            }}
          >
            Sign out
          </button>
        </div>
      </nav>
      <main>
        {page === 'overview' && <Overview />}
        {page === 'users' && <Users />}
        {page === 'flags' && <Flags />}
        {page === 'review' && <Review />}
        {page === 'reports' && <Reports />}
        {page === 'packs' && <AiPacks />}
        {page === 'audit' && <Audit />}
      </main>
    </div>
  );
}

function Login({ notice, onLogin }: { notice: string | null; onLogin: (me: Me) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <main className="login">
      <h2>Lamma Admin</h2>
      {notice && !error && (
        <div className="notice" role="status">
          {notice}
        </div>
      )}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            const session = await post<{ user: Me; accessToken: string; refreshToken?: string }>('/auth/login', {
              email: email.trim(),
              password,
            });
            if (!session.user?.isAdmin) {
              setSession(session);
              void signOut();
              throw new Error('This account is not an admin.');
            }
            setSession(session);
            onLogin(session.user);
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label htmlFor="login-email">Email</label>
        <input
          id="login-email"
          name="username"
          type="email"
          autoComplete="username"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
        <label htmlFor="login-password">Password</label>
        <input
          id="login-password"
          name="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
        <button className="btn primary" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
      </form>
    </main>
  );
}
