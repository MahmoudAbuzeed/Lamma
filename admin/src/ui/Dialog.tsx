import { useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';

/**
 * A modal on the native <dialog>: showModal() makes the rest of the page inert, keeps focus
 * inside and closes on Escape. Focus goes back to the button that opened it by hand, because
 * React removes the element before the browser could restore it.
 */
export function Dialog({
  title,
  onClose,
  children,
  wide = false,
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      dialog?.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={wide ? 'wide' : undefined}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <h3 id={titleId}>{title}</h3>
      {children}
    </dialog>
  );
}

/**
 * A dialog around a form. `onSubmit` throws to show its error and keep the dialog open; it
 * resolves to close it.
 */
export function FormDialog({
  title,
  confirmLabel,
  tone = 'primary',
  onSubmit,
  onClose,
  children,
}: {
  title: ReactNode;
  confirmLabel: string;
  tone?: 'primary' | 'danger';
  onSubmit: () => Promise<void>;
  onClose: () => void;
  children?: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit();
      onClose();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <Dialog title={title} onClose={onClose}>
      <form onSubmit={submit} className="dialog-form">
        {children}
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={`btn ${tone === 'danger' ? 'danger solid' : 'primary'}`} disabled={busy}>
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export interface ReasonField {
  label: string;
  required: boolean;
  initial?: string;
  hint?: string;
  maxLength?: number;
}

/** A confirmation, with a reason to type when the action needs one. */
export function ActionDialog({
  title,
  message,
  confirmLabel,
  tone = 'primary',
  reason,
  onConfirm,
  onClose,
}: {
  title: ReactNode;
  message?: ReactNode;
  confirmLabel: string;
  tone?: 'primary' | 'danger';
  reason?: ReasonField;
  onConfirm: (reason: string | undefined) => Promise<void>;
  onClose: () => void;
}) {
  const [text, setText] = useState(reason?.initial ?? '');
  const fieldId = useId();
  const hintId = useId();
  const max = reason?.maxLength ?? 300;
  return (
    <FormDialog
      title={title}
      confirmLabel={confirmLabel}
      tone={tone}
      onClose={onClose}
      onSubmit={async () => {
        const value = text.trim();
        if (reason?.required && !value) throw new Error(`${reason.label} is required.`);
        await onConfirm(reason && value ? value : undefined);
      }}
    >
      {message && <div className="dialog-message">{message}</div>}
      {reason && (
        <div className="field">
          <label htmlFor={fieldId}>
            {reason.label}
            {!reason.required && <span className="muted"> (optional)</span>}
          </label>
          <textarea
            id={fieldId}
            dir="auto"
            rows={3}
            value={text}
            maxLength={max}
            required={reason.required}
            aria-describedby={reason.hint ? hintId : undefined}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="field-foot">
            {reason.hint && (
              <span id={hintId} className="muted">
                {reason.hint}
              </span>
            )}
            <span className="muted counter">
              {text.length}/{max}
            </span>
          </div>
        </div>
      )}
    </FormDialog>
  );
}
