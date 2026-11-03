import { useEffect, useState } from 'react';
import { get, post, setToken, getToken } from './api';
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

export function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [checking, setChecking] = useState(!!getToken());
  const [page, setPage] = useState<Page>('overview');

  useEffect(() => {
    if (!getToken()) return;
    get<Me>('/auth/me')
      .then((u) => (u.isAdmin ? setMe(u) : setToken(null)))
      .catch(() => setToken(null))
      .finally(() => setChecking(false));
  }, []);

  if (checking) return <main className="login">Checking session…</main>;
  if (!me) return <Login onLogin={setMe} />;

  return (
    <div className="shell">
      <nav>
        <h1>Lamma Admin</h1>
        {PAGES.map(([key, label]) => (
          <button key={key} className={page === key ? 'active' : ''} onClick={() => setPage(key)}>
            {label}
          </button>
        ))}
        <div className="who">
          {me.email ?? me.name}
          <br />
          <a
            href="#"
            onClick={(e) => {
              e.preventDefault();
              post('/auth/logout', { everywhere: false }).catch(() => undefined);
              setToken(null);
              setMe(null);
            }}
          >
            Sign out
          </a>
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

function Login({ onLogin }: { onLogin: (me: Me) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <main className="login">
      <h2>Lamma Admin</h2>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            const session = await post<{ user: Me; accessToken: string }>('/auth/login', { email, password });
            if (!session.user?.isAdmin) throw new Error('This account is not an admin');
            setToken(session.accessToken);
            onLogin(session.user);
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <input type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <input type="password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        <button className="btn primary" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        {error && <div className="error">{error}</div>}
      </form>
    </main>
  );
}
