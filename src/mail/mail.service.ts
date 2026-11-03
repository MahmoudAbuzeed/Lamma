import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import { baseLayout as renderBaseLayout } from './mail-layout';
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
      this.logger.log(
        `[MAIL-DRY] To: ${options.to} | Subject: ${options.subject} | ${options.text ?? ''}`,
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
  ): Promise<void> {
    await this.send({
      to,
      subject: template.subject,
      html: renderBaseLayout(
        { year: this.year, frontendUrl: this.appLinkBase },
        template.theme,
        template.preheader,
        template.body,
      ),
      text: template.text,
    });
  }

  async sendOtpEmail(to: string, name: string, otp: string): Promise<void> {
    await this.sendTemplated(to, otpTemplate(name, otp));
  }

  async sendWelcomeEmail(to: string, name: string): Promise<void> {
    await this.sendTemplated(to, welcomeTemplate(name, this.appLinkBase));
  }

  async sendPasswordResetCodeEmail(
    to: string,
    name: string,
    code: string,
  ): Promise<void> {
    await this.sendTemplated(to, passwordResetCodeTemplate(name, code));
  }

  async sendPasswordChangedEmail(to: string, name: string): Promise<void> {
    await this.sendTemplated(
      to,
      passwordChangedTemplate(name, this.appLinkBase),
    );
  }

  async sendAccountLockedEmail(to: string, name: string): Promise<void> {
    await this.sendTemplated(to, accountLockedTemplate(name, this.appLinkBase));
  }

  async sendAccountDeletedEmail(to: string, name: string): Promise<void> {
    await this.sendTemplated(
      to,
      accountDeletedTemplate(name, this.appLinkBase),
    );
  }

  async sendNewUserNotificationEmail(user: NewUserPayload): Promise<void> {
    if (!this.contactEmail) return;
    await this.sendTemplated(
      this.contactEmail,
      newUserNotificationTemplate(user, this.appLinkBase),
    );
  }
}
