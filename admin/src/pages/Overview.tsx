import { get } from '../api';
import { useLoad } from '../hooks';

interface Stats {
  users: { total: number; guests: number; new24h: number; active7d: number };
  quizzes: { total: number; byStatus: Record<string, number> };
  activity: { plays24h: number; rooms24h: number; matches24h: number };
  moderation: { openReports: number; reviewQueue: number };
  ai: { available: boolean; recentCalls: number };
  redis: boolean;
}
interface AiUsage {
  available: boolean;
  calls: number;
  totals: { input: number; output: number; cacheRead: number; cacheWrite: number };
  byModel: Record<string, number>;
}

const num = (n: number) => n.toLocaleString();

export function Overview() {
  const stats = useLoad(() => get<Stats>('/admin/stats'));
  const ai = useLoad(() => get<AiUsage>('/admin/ai-usage'));
  const s = stats.data;
  const refreshing = stats.loading || ai.loading;
  return (
    <>
      <div className="row">
        <h2 style={{ margin: 0 }}>Overview</h2>
        <button
          className="btn"
          disabled={refreshing}
          onClick={() => {
            stats.reload();
            ai.reload();
          }}
        >
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      {stats.error && (
        <div className="error" role="alert">
          Could not load the stats: {stats.error}
        </div>
      )}
      {!s && stats.loading && (
        <p className="muted" role="status">
          Loading stats…
        </p>
      )}
      {s && (
        <>
          <div className="cards">
            <Card k="Accounts" v={num(s.users.total)} />
            <Card k="Guests" v={num(s.users.guests)} />
            <Card k="New accounts (24h)" v={num(s.users.new24h)} />
            <Card k="Active (7d)" v={num(s.users.active7d)} />
            <Card k="Quizzes (not removed)" v={num(s.quizzes.total)} />
            <Card k="Plays (24h)" v={num(s.activity.plays24h)} />
            <Card k="Rooms (24h)" v={num(s.activity.rooms24h)} />
            <Card k="Matches (24h)" v={num(s.activity.matches24h)} />
            <Card k="Open reports" v={num(s.moderation.openReports)} />
            <Card k="Review queue" v={num(s.moderation.reviewQueue)} />
            <Card k="AI" v={s.ai.available ? 'available' : 'unavailable'} />
            <Card k="Redis" v={s.redis ? 'ok' : 'not responding'} tone={s.redis ? undefined : 'bad'} />
          </div>
          <h2>Quizzes by status</h2>
          <table className="narrow">
            <thead>
              <tr>
                <th scope="col">Status</th>
                <th scope="col" className="num">Quizzes</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(s.quizzes.byStatus).map(([k, v]) => (
                <tr key={k}>
                  <td>{k}</td>
                  <td className="num">{num(v)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <h2 style={{ marginTop: 24 }}>AI usage</h2>
      <p className="muted">
        The last 200 model calls the API server has made since it last started. They are kept in memory, so a restart
        or a deploy empties this list.
      </p>
      {ai.error && (
        <div className="error" role="alert">
          Could not load AI usage: {ai.error}
        </div>
      )}
      {!ai.data && ai.loading && (
        <p className="muted" role="status">
          Loading AI usage…
        </p>
      )}
      {ai.data && <AiUsageView usage={ai.data} />}
    </>
  );
}

function AiUsageView({ usage }: { usage: AiUsage }) {
  const models = Object.entries(usage.byModel ?? {}).sort((a, b) => b[1] - a[1]);
  return (
    <>
      <div className="cards">
        <Card k="AI" v={usage.available ? 'available' : 'unavailable'} />
        <Card k="Calls" v={num(usage.calls)} />
        <Card k="Input tokens" v={num(usage.totals.input)} />
        <Card k="Output tokens" v={num(usage.totals.output)} />
        <Card k="Cache read tokens" v={num(usage.totals.cacheRead)} />
        <Card k="Cache write tokens" v={num(usage.totals.cacheWrite)} />
      </div>
      {usage.calls === 0 ? (
        <p className="muted">No model calls since the API server last started.</p>
      ) : (
        <table className="narrow">
          <thead>
            <tr>
              <th scope="col">Model</th>
              <th scope="col" className="num">Calls</th>
            </tr>
          </thead>
          <tbody>
            {models.map(([model, calls]) => (
              <tr key={model}>
                <td>
                  <code>{model}</code>
                </td>
                <td className="num">{num(calls)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

function Card({ k, v, tone }: { k: string; v: number | string; tone?: 'bad' }) {
  return (
    <div className="card">
      <div className="k">{k}</div>
      <div className={`v${tone === 'bad' ? ' bad' : ''}`}>{v}</div>
    </div>
  );
}
