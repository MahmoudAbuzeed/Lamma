import { useId, useState, type ReactElement } from 'react';
import { get, post, qs } from '../api';
import { fmtDate, usePaged } from '../hooks';
import type { Page } from '../lib/paging';
import { QuizReviewDialog } from '../components/QuizReview';
import { ActionDialog } from '../ui/Dialog';
import { ListFooter } from '../ui/ListFooter';

interface Report {
  id: string;
  targetType: 'QUIZ' | 'COMMENT' | 'USER' | 'ROOM' | 'MODE';
  targetId: string;
  reason: string;
  details: string | null;
  status: 'OPEN' | 'ACTIONED' | 'DISMISSED';
  aiVerdict: unknown;
  createdAt: string;
  reporter?: { id: string; name: string; username: string | null } | null;
}
type Action = 'dismiss' | 'unlist' | 'remove' | 'ban_user' | 'delete_comment';
type Status = Report['status'];

/** Whose account `ban_user` bans; the server bans nobody for a room or a mode. */
const BAN_LABEL: Partial<Record<Report['targetType'], string>> = {
  QUIZ: 'Ban author',
  COMMENT: 'Ban commenter',
  USER: 'Ban user',
};

const NOTE_MAX = 300;

const banPrefill = (r: Report) => {
  const text = `Reported for ${r.reason}${r.details ? `: ${r.details}` : ''}`;
  return text.length > NOTE_MAX ? `${text.slice(0, NOTE_MAX - 1)}…` : text;
};

export function Reports() {
  const [status, setStatus] = useState<Status>('OPEN');
  const statusId = useId();
  const reports = usePaged(
    (cursor) => get<Page<Report>>(`/admin/curation/reports${qs({ status, cursor })}`),
    [status],
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<ReactElement | null>(null);
  const [viewing, setViewing] = useState<Report | null>(null);
  const close = () => setDialog(null);

  const resolve = async (r: Report, action: Action, note?: string) => {
    await post(`/admin/curation/reports/${encodeURIComponent(r.id)}/resolve`, { action, ...(note && { note }) });
    reports.remove(r.id);
  };

  const dismiss = async (r: Report) => {
    setBusy(r.id);
    setError(null);
    try {
      await resolve(r, 'dismiss');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const confirmAction = (r: Report, action: Exclude<Action, 'dismiss'>) => {
    const auditNote = { label: 'Note for the audit log', required: false, maxLength: NOTE_MAX };
    const spec = {
      unlist: {
        title: 'Unlist the reported quiz?',
        message: 'It is hidden from every list and search.',
        label: 'Unlist',
        tone: 'primary' as const,
        reason: auditNote,
      },
      remove: {
        title: 'Remove the reported quiz?',
        message: 'It is removed for everyone, including its author.',
        label: 'Remove',
        tone: 'danger' as const,
        reason: auditNote,
      },
      delete_comment: {
        title: 'Delete the reported comment?',
        message: 'The comment disappears for everyone.',
        label: 'Delete comment',
        tone: 'danger' as const,
        reason: auditNote,
      },
      ban_user: {
        title: `${BAN_LABEL[r.targetType] ?? 'Ban'}?`,
        message: 'Every request from that account is refused until an admin unbans it on the Users page.',
        label: 'Ban',
        tone: 'danger' as const,
        reason: {
          label: 'Ban reason',
          required: true,
          initial: banPrefill(r),
          maxLength: NOTE_MAX,
          hint: 'Shown to the player, and kept in the audit log.',
        },
      },
    }[action];
    setDialog(
      <ActionDialog
        title={spec.title}
        message={spec.message}
        confirmLabel={spec.label}
        tone={spec.tone}
        reason={spec.reason}
        onClose={close}
        onConfirm={(note) => resolve(r, action, note)}
      />,
    );
  };

  return (
    <>
      <div className="row">
        <h2 style={{ margin: 0 }}>Reports</h2>
        <label htmlFor={statusId} className="sr-only">
          Report status
        </label>
        <select id={statusId} value={status} onChange={(e) => setStatus(e.target.value as Status)}>
          <option value="OPEN">Open</option>
          <option value="ACTIONED">Actioned</option>
          <option value="DISMISSED">Dismissed</option>
        </select>
      </div>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {reports.error && (
        <div className="error" role="alert">
          {reports.error}
        </div>
      )}
      <table>
        <thead>
          <tr>
            <th scope="col">Target</th>
            <th scope="col">Reason</th>
            <th scope="col">AI verdict</th>
            <th scope="col">Reported</th>
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody>
          {(reports.items ?? []).map((r) => (
            <tr key={r.id}>
              <td>
                <span className="pill">{r.targetType}</span>
                <br />
                <span className="muted id">{r.targetId}</span>
                {r.targetType === 'QUIZ' && (
                  <>
                    <br />
                    <button type="button" className="linklike" onClick={() => setViewing(r)}>
                      Read the quiz
                    </button>
                  </>
                )}
              </td>
              <td>
                <strong>{r.reason}</strong>
                {r.details && (
                  <>
                    <br />
                    <span>{r.details}</span>
                  </>
                )}
                {r.reporter && (
                  <>
                    <br />
                    <span className="muted">
                      by <bdi>{r.reporter.name}</bdi>
                    </span>
                  </>
                )}
              </td>
              <td>
                {r.aiVerdict ? (
                  <details>
                    <summary>verdict</summary>
                    <pre>{JSON.stringify(r.aiVerdict, null, 2)}</pre>
                  </details>
                ) : (
                  <span className="muted">—</span>
                )}
              </td>
              <td>{fmtDate(r.createdAt)}</td>
              <td>
                {r.status === 'OPEN' ? (
                  <div className="row" style={{ marginBottom: 0 }}>
                    <button className="btn" disabled={busy === r.id} onClick={() => dismiss(r)}>
                      {busy === r.id ? 'Dismissing…' : 'Dismiss'}
                    </button>
                    {r.targetType === 'QUIZ' && (
                      <>
                        <button className="btn" onClick={() => confirmAction(r, 'unlist')}>
                          Unlist…
                        </button>
                        <button className="btn danger" onClick={() => confirmAction(r, 'remove')}>
                          Remove…
                        </button>
                      </>
                    )}
                    {r.targetType === 'COMMENT' && (
                      <button className="btn danger" onClick={() => confirmAction(r, 'delete_comment')}>
                        Delete comment…
                      </button>
                    )}
                    {BAN_LABEL[r.targetType] && (
                      <button className="btn danger" onClick={() => confirmAction(r, 'ban_user')}>
                        {BAN_LABEL[r.targetType]}…
                      </button>
                    )}
                  </div>
                ) : (
                  <span className="pill">{r.status.toLowerCase()}</span>
                )}
              </td>
            </tr>
          ))}
          {reports.items && reports.items.length === 0 && (
            <tr>
              <td colSpan={5} className="muted">
                No {status.toLowerCase()} reports.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <ListFooter
        loading={reports.loading}
        loadingMore={reports.loadingMore}
        hasMore={reports.hasMore}
        count={reports.items?.length ?? 0}
        onLoadMore={reports.loadMore}
      />
      {viewing && (
        <QuizReviewDialog
          quizId={viewing.targetId}
          fallbackTitle="Reported quiz"
          onClose={() => setViewing(null)}
        />
      )}
      {dialog}
    </>
  );
}
