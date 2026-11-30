import { useState, type ReactElement } from 'react';
import { get, put } from '../api';
import { useLoad } from '../hooks';
import { ActionDialog } from '../ui/Dialog';

interface Flag {
  key: string;
  enabled: boolean;
  label?: string;
  description?: string | null;
  category?: string;
}

export function Flags() {
  const flags = useLoad(() => get<Flag[]>('/admin/feature-flags'));
  const [dialog, setDialog] = useState<ReactElement | null>(null);

  const toggle = (f: Flag) =>
    setDialog(
      <ActionDialog
        title={
          <>
            {f.enabled ? 'Disable' : 'Enable'} <code>{f.key}</code>?
          </>
        }
        message={
          <>
            {f.label && <p>{f.label}</p>}
            <p>The API caches flags, so the change reaches every request within about 30 seconds.</p>
          </>
        }
        confirmLabel={f.enabled ? 'Disable' : 'Enable'}
        tone={f.enabled ? 'danger' : 'primary'}
        onClose={() => setDialog(null)}
        onConfirm={async () => {
          const saved = await put<Flag>(`/admin/feature-flags/${encodeURIComponent(f.key)}`, { enabled: !f.enabled });
          flags.setData((list) => (list ?? []).map((x) => (x.key === f.key ? { ...x, enabled: saved.enabled } : x)));
        }}
      />,
    );

  const groups = new Map<string, Flag[]>();
  for (const f of flags.data ?? []) {
    const g = f.category ?? 'other';
    groups.set(g, [...(groups.get(g) ?? []), f]);
  }
  return (
    <>
      <h2>Feature flags</h2>
      <p className="muted">Money and AI flags are fail-closed: off unless explicitly on.</p>
      {flags.error && (
        <div className="error" role="alert">
          {flags.error}
        </div>
      )}
      {flags.loading && !flags.data && (
        <p className="muted" role="status">
          Loading flags…
        </p>
      )}
      {[...groups.entries()].map(([g, list]) => (
        <section key={g} style={{ marginBottom: 20 }}>
          <h3 className="group-title">{g}</h3>
          <table>
            <tbody>
              {list.map((f) => (
                <tr key={f.key}>
                  <td style={{ width: 240 }}>
                    <code>{f.key}</code>
                  </td>
                  <td>
                    {f.label ?? ''}
                    {f.description && (
                      <>
                        <br />
                        <span className="muted">{f.description}</span>
                      </>
                    )}
                  </td>
                  <td style={{ width: 90 }}>
                    <span className={`pill ${f.enabled ? 'on' : 'off'}`}>{f.enabled ? 'on' : 'off'}</span>
                  </td>
                  <td style={{ width: 110 }}>
                    <button className="btn" onClick={() => toggle(f)}>
                      {f.enabled ? 'Disable…' : 'Enable…'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
      {dialog}
    </>
  );
}
