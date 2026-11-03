import { get } from '../api';
import { useLoad } from '../hooks';

interface Stats {
  users: { total: number; guests: number; new24h: number; active7d: number };
  quizzes: { total: number; byStatus: Record<string, number> };
  activity: { plays24h: number; rooms24h: number; matches24h: number };
  moderation: { openReports: number; reviewQueue: number };
  ai: { available: boolean; recentCalls: number };
  redis: unknown;
}
interface AiUsage {
  totals: { input: number; output: number; cacheRead: number; cacheWrite: number };
  calls: number;
  byModel?: Record<string, number>;
}

export function Overview() {
  const stats = useLoad(() => get<Stats>('/admin/stats'));
  const ai = useLoad(() => get<AiUsage>('/admin/ai-usage'));
  if (stats.error) return <div className="error">{stats.error}</div>;
  const s = stats.data;
  return (
    <>
      <div className="row">
        <h2 style={{ margin: 0 }}>Overview</h2>
        <button className="btn" onClick={() => { stats.reload(); ai.reload(); }}>Refresh</button>
      </div>
      {s && (
        <>
          <div className="cards">
            <Card k="Users" v={s.users.total} />
            <Card k="Guests" v={s.users.guests} />
            <Card k="New (24h)" v={s.users.new24h} />
            <Card k="Active (7d)" v={s.users.active7d} />
            <Card k="Quizzes" v={s.quizzes.total} />
            <Card k="Plays (24h)" v={s.activity.plays24h} />
            <Card k="Rooms (24h)" v={s.activity.rooms24h} />
            <Card k="Matches (24h)" v={s.activity.matches24h} />
            <Card k="Open reports" v={s.moderation.openReports} />
            <Card k="Review queue" v={s.moderation.reviewQueue} />
            <Card k="AI" v={s.ai.available ? 'on' : 'off'} />
            <Card k="Redis" v={String(s.redis)} />
          </div>
          <h2>Quizzes by status</h2>
          <table>
            <tbody>
              {Object.entries(s.quizzes.byStatus).map(([k, v]) => (
                <tr key={k}><td>{k}</td><td>{v}</td></tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <h2 style={{ marginTop: 24 }}>AI usage (this task, recent calls)</h2>
      {ai.data ? (
        <details open>
          <summary>{ai.data.calls ?? ai.data.totals ? 'totals' : 'none'}</summary>
          <pre>{JSON.stringify(ai.data, null, 2)}</pre>
        </details>
      ) : (
        <span className="muted">{ai.error ?? 'loading…'}</span>
      )}
    </>
  );
}

function Card({ k, v }: { k: string; v: number | string }) {
  return (
    <div className="card">
      <div className="k">{k}</div>
      <div className="v">{v}</div>
    </div>
  );
}
