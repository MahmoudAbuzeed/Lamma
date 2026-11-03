import { useState } from 'react';
import { get, put } from '../api';
import { useLoad } from '../hooks';

interface Flag { key: string; enabled: boolean; label?: string; description?: string; category?: string }

export function Flags() {
  const flags = useLoad(() => get<Flag[]>('/admin/feature-flags'));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toggle = async (f: Flag) => {
    if (!confirm(`${f.enabled ? 'Disable' : 'Enable'} "${f.key}"? Takes effect on every task within ~30 s.`)) return;
    setBusy(f.key);
    setError(null);
    try {
      await put(`/admin/feature-flags/${f.key}`, { enabled: !f.enabled });
      flags.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const groups = new Map<string, Flag[]>();
  for (const f of flags.data ?? []) {
    const g = f.category ?? 'other';
    groups.set(g, [...(groups.get(g) ?? []), f]);
  }
  return (
    <>
      <h2>Feature flags</h2>
      <p className="muted">Money and AI flags are fail-closed: off unless explicitly on.</p>
      {error && <div className="error">{error}</div>}
      {flags.error && <div className="error">{flags.error}</div>}
      {[...groups.entries()].map(([g, list]) => (
        <div key={g} style={{ marginBottom: 20 }}>
          <h3 style={{ margin: '12px 0 8px', fontSize: 14, textTransform: 'uppercase', color: 'var(--muted)' }}>{g}</h3>
          <table>
            <tbody>
              {list.map((f) => (
                <tr key={f.key}>
                  <td style={{ width: 240 }}><code>{f.key}</code></td>
                  <td>{f.label ?? ''}{f.description && <><br /><span className="muted">{f.description}</span></>}</td>
                  <td style={{ width: 90 }}><span className={`pill ${f.enabled ? 'on' : 'off'}`}>{f.enabled ? 'on' : 'off'}</span></td>
                  <td style={{ width: 110 }}>
                    <button className="btn" disabled={busy === f.key} onClick={() => toggle(f)}>
                      {f.enabled ? 'Disable' : 'Enable'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </>
  );
}
