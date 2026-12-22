import {
  reportNotificationTemplate,
  type ReportNotice,
} from './templates/report-notification.template';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { siteAssets } from '../app-link/landing/landing.assets';
import { renderMail } from './mail-layout';
import type { MailTransport } from './transports/mail-transport';
import { ResendTransport } from './transports/resend.transport';
import { SmtpTransport } from './transports/smtp.transport';
import { Locale, toLocale } from '../i18n';
import type { BuiltTemplate } from './templates/types';
import { otpTemplate } from './templates/otp.template';
import { welcomeTemplate } from './templates/welcome.template';
import { passwordResetCodeTemplate } from './templates/password-reset-code.template';
import { passwordChangedTemplate } from './templates/password-changed.template';
import { accountLockedTemplate } from './templates/account-locked.template';
import { accountDeletedTemplate } from './templates/account-deleted.template';
import {
  newUserNotificationTemplate,
  type NewUserPayload,
} from './templates/new-user-notification.template';

interface SendMailOptions {
  to: string;
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
  /** One-time code carried in the body, surfaced in the dry-run log. */
  code?: string;
}

/** Resend when its key is set, else SMTP when a host is set, else none (dry run). */
function pickTransport(config: ConfigService): MailTransport | null {
  const resendKey = config.get<string>('RESEND_API_KEY');
  if (resendKey) return new ResendTransport(resendKey);
  const host = config.get<string>('SMTP_HOST');
  if (!host) return null;
  return new SmtpTransport({
    host,
    port: Number(config.get<number | string>('SMTP_PORT')) || 587,
    secure: asFlag(config.get<boolean | string>('SMTP_SECURE')),
    user: config.get<string>('SMTP_USER'),
    pass: config.get<string>('SMTP_PASS'),
  });
}

/** Validated config hands over a boolean; a raw env value is still a string. */
function asFlag(value: boolean | string | undefined): boolean | undefined {
  if (value === undefined || value === '') return undefined;
  return value === true || String(value).toLowerCase() === 'true';
}

// Reserved names (RFC 2606, RFC 6761) and mDNS `.local`: mail there can only bounce,
// and bounces count against the sending domain.
const UNDELIVERABLE_DOMAIN =
  /(^|\.)(test|example|invalid|localhost|local)$|(^|\.)example\.(com|net|org)$/i;

export function canReceiveMail(to: string): boolean {
  const domain = to.slice(to.lastIndexOf('@') + 1);
  return !UNDELIVERABLE_DOMAIN.test(domain);
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly transport: MailTransport | null;
  private readonly fromEmail: string;
  private readonly fromName: string;
  private readonly contactEmail: string;
  private readonly reportEmail: string;
  private readonly appLinkBase: string;
  private readonly year = new Date().getFullYear();
  /** The pictures and fonts an email shows are files of `site/` on the link host. */
  private readonly site = siteAssets();

  constructor(private readonly config: ConfigService) {
    this.fromEmail = config.get<string>('MAIL_FROM', 'noreply@example.com');
    this.fromName = config.get<string>('MAIL_FROM_NAME', 'Lamma');
    this.contactEmail = config.get<string>('CONTACT_EMAIL', '');
    this.reportEmail = config.get<string>('REPORT_EMAIL', '');
    this.appLinkBase = config
      .get<string>('APP_LINK_BASE', 'https://app.example.com')
      .replace(/\/+$/, '');

    this.transport = pickTransport(config);
    if (this.transport) {
      this.logger.log(`Mail goes out via ${this.transport.name}`);
    } else {
      this.logger.warn(
        'Neither RESEND_API_KEY nor SMTP_HOST is set: emails are logged, not sent',
      );
    }
  }

  /**
   * Rejects when the provider refuses or cannot be reached. Callers run this through
   * `runInBackground`, which logs the failure with its context and reports it to Sentry.
   */
  private async send(options: SendMailOptions): Promise<void> {
    if (!this.transport || !canReceiveMail(options.to)) {
      // `code=` keeps the one-time code machine-readable in every locale.
      this.logger.log(
        `[MAIL-DRY] To: ${options.to} | Subject: ${options.subject} | code=${options.code ?? '-'} | ${options.text ?? ''}`,
      );
      return;
    }
    await this.transport.deliver({
      from: `"${this.fromName}" <${this.fromEmail}>`,
      to: options.to,
      subject: options.subject,
      html: options.html,
      ...(options.text && { text: options.text }),
      ...(options.replyTo && { replyTo: options.replyTo }),
    });
    this.logger.log(
      `Email sent via ${this.transport.name} to ${options.to}: ${options.subject}`,
    );
  }

  private async sendTemplated(
    to: string,
    template: BuiltTemplate,
    locale: Locale,
    meta: { code?: string } = {},
  ): Promise<void> {
    await this.send({
      to,
      subject: template.subject,
      html: renderMail(
        {
          year: this.year,
          baseUrl: this.appLinkBase,
          locale,
          asset: (path) => `${this.appLinkBase}${this.site(path)}`,
        },
        template,
      ),
      text: template.text,
      ...(meta.code && { code: meta.code }),
    });
  }

  async sendOtpEmail(
    to: string,
    name: string,
    otp: string,
    locale?: unknown,
  ): Promise<void> {
    const l = toLocale(locale);
    await this.sendTemplated(to, otpTemplate(l, name, otp), l, { code: otp });
  }

  async sendWelcomeEmail(
    to: string,
    name: string,
    locale?: unknown,
  ): Promise<void> {
    const l = toLocale(locale);
    await this.sendTemplated(to, welcomeTemplate(l, name, this.appLinkBase), l);
  }

  async sendPasswordResetCodeEmail(
    to: string,
    name: string,
    code: string,
    locale?: unknown,
  ): Promise<void> {
    const l = toLocale(locale);
    await this.sendTemplated(to, passwordResetCodeTemplate(l, name, code), l, {
      code,
    });
  }

  async sendPasswordChangedEmail(
    to: string,
    name: string,
    locale?: unknown,
  ): Promise<void> {
    const l = toLocale(locale);
    await this.sendTemplated(
      to,
      passwordChangedTemplate(l, name, this.appLinkBase),
      l,
    );
  }

  async sendAccountLockedEmail(
    to: string,
    name: string,
    lock: { attempts: number; minutes: number },
    locale?: unknown,
  ): Promise<void> {
    const l = toLocale(locale);
    await this.sendTemplated(
      to,
      accountLockedTemplate(l, name, this.appLinkBase, lock),
      l,
    );
  }

  async sendAccountDeletedEmail(
    to: string,
    name: string,
    locale?: unknown,
  ): Promise<void> {
    const l = toLocale(locale);
    await this.sendTemplated(
      to,
      accountDeletedTemplate(l, name, this.appLinkBase),
      l,
    );
  }

  /** A player's report, to whoever answers them; always English. */
  async sendReportNotificationEmail(report: ReportNotice): Promise<void> {
    const to = this.reportEmail || this.contactEmail;
    if (!to) return;
    await this.sendTemplated(to, reportNotificationTemplate(report), 'en');
  }

  /** Internal notice to the team; always English. */
  async sendNewUserNotificationEmail(user: NewUserPayload): Promise<void> {
    if (!this.contactEmail) return;
    await this.sendTemplated(
      this.contactEmail,
      newUserNotificationTemplate(user),
      'en',
    );
  }
}
