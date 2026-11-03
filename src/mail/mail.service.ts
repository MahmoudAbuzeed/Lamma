import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import { baseLayout as renderBaseLayout } from './mail-layout';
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

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private transporter: nodemailer.Transporter | null = null;
  private readonly fromEmail: string;
  private readonly fromName: string;
  private readonly contactEmail: string;
  private readonly appLinkBase: string;
  private readonly year = new Date().getFullYear();

  constructor(private readonly config: ConfigService) {
    this.fromEmail = config.get<string>('MAIL_FROM', 'noreply@example.com');
    this.fromName = config.get<string>('MAIL_FROM_NAME', 'Lamma');
    this.contactEmail = config.get<string>('CONTACT_EMAIL', '');
    this.appLinkBase = config.get<string>(
      'APP_LINK_BASE',
      'https://app.example.com',
    );

    const host = config.get<string>('SMTP_HOST');
    if (host) {
      this.transporter = nodemailer.createTransport({
        host,
        port: Number(config.get<string>('SMTP_PORT', '587')),
        secure: config.get<string>('SMTP_SECURE', 'false') === 'true',
        auth: {
          user: config.get<string>('SMTP_USER'),
          pass: config.get<string>('SMTP_PASS'),
        },
      });
      this.logger.log(`Mail transport configured: ${host}`);
    } else {
      this.logger.warn('SMTP_HOST not set: emails are logged, not sent');
    }
  }

  private async send(options: SendMailOptions): Promise<void> {
    if (!this.transporter) {
      // `code=` keeps the one-time code machine-readable in every locale.
      this.logger.log(
        `[MAIL-DRY] To: ${options.to} | Subject: ${options.subject} | code=${options.code ?? '-'} | ${options.text ?? ''}`,
      );
      return;
    }
    try {
      await this.transporter.sendMail({
        from: `"${this.fromName}" <${this.fromEmail}>`,
        to: options.to,
        subject: options.subject,
        html: options.html,
        ...(options.text && { text: options.text }),
        ...(options.replyTo && { replyTo: options.replyTo }),
      });
      this.logger.log(`Email sent to ${options.to}: ${options.subject}`);
    } catch (err) {
      this.logger.error(`Failed to send email to ${options.to}`, err);
    }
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
      html: renderBaseLayout(
        { year: this.year, frontendUrl: this.appLinkBase, locale },
        template.theme,
        template.preheader,
        template.body,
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

  /** Internal notice to the team; always English. */
  async sendNewUserNotificationEmail(user: NewUserPayload): Promise<void> {
    if (!this.contactEmail) return;
    await this.sendTemplated(
      this.contactEmail,
      newUserNotificationTemplate(user, this.appLinkBase),
      'en',
    );
  }
}
