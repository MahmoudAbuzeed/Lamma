export type MailKind =
  | 'otp'
  | 'welcome'
  | 'reset'
  | 'password-changed'
  | 'locked'
  | 'deleted'
  | 'new-user'
  | 'report';

export interface SentMail {
  kind: MailKind;
  to: string;
  code?: string;
  locale?: unknown;
}

/** Stands in for MailService: records every send so tests read OTP and reset codes. */
export class FakeMailService {
  readonly sent: SentMail[] = [];

  private push(m: SentMail) {
    this.sent.push(m);
    return Promise.resolve();
  }

  sendOtpEmail(to: string, _name: string, otp: string, locale?: unknown) {
    return this.push({ kind: 'otp', to, code: otp, locale });
  }
  sendWelcomeEmail(to: string, _name: string, locale?: unknown) {
    return this.push({ kind: 'welcome', to, locale });
  }
  sendPasswordResetCodeEmail(
    to: string,
    _name: string,
    code: string,
    locale?: unknown,
  ) {
    return this.push({ kind: 'reset', to, code, locale });
  }
  sendPasswordChangedEmail(to: string, _name: string, locale?: unknown) {
    return this.push({ kind: 'password-changed', to, locale });
  }
  sendAccountLockedEmail(
    to: string,
    _name: string,
    _lock: unknown,
    locale?: unknown,
  ) {
    return this.push({ kind: 'locked', to, locale });
  }
  sendAccountDeletedEmail(to: string, _name: string, locale?: unknown) {
    return this.push({ kind: 'deleted', to, locale });
  }
  sendNewUserNotificationEmail(user: { email?: string; phone?: string }) {
    return this.push({ kind: 'new-user', to: user.email ?? user.phone ?? '' });
  }

  /** Filed under the reason, as the address is the server's own setting. */
  sendReportNotificationEmail(report: { targetType: string }) {
    return this.push({ kind: 'report', to: report.targetType });
  }

  /** Most recent code of a kind sent to an address; waits briefly because sends run in the background. */
  async lastCode(to: string, kind: 'otp' | 'reset' = 'otp'): Promise<string> {
    const t0 = Date.now();
    for (;;) {
      const hit = [...this.sent]
        .reverse()
        .find((m) => m.to === to && m.kind === kind && m.code);
      if (hit?.code) return hit.code;
      if (Date.now() - t0 > 5_000)
        throw new Error(`no ${kind} code mailed to ${to}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  count(to: string, kind?: MailKind): number {
    return this.sent.filter((m) => m.to === to && (!kind || m.kind === kind))
      .length;
  }
}
