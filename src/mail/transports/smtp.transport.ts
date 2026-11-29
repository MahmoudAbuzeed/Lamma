import * as nodemailer from 'nodemailer';
import type { MailTransport, OutgoingMail } from './mail-transport';

export interface SmtpSettings {
  host: string;
  port: number;
  /** Undefined lets nodemailer choose: implicit TLS on 465, STARTTLS elsewhere. */
  secure?: boolean;
  user?: string;
  pass?: string;
}

export class SmtpTransport implements MailTransport {
  readonly name = 'smtp';
  private readonly transporter: nodemailer.Transporter;

  constructor(settings: SmtpSettings) {
    this.transporter = nodemailer.createTransport({
      host: settings.host,
      port: settings.port,
      ...(settings.secure !== undefined && { secure: settings.secure }),
      ...(settings.user && {
        auth: { user: settings.user, pass: settings.pass },
      }),
    });
  }

  async deliver(mail: OutgoingMail): Promise<void> {
    await this.transporter.sendMail({
      from: mail.from,
      to: mail.to,
      subject: mail.subject,
      html: mail.html,
      ...(mail.text && { text: mail.text }),
      ...(mail.replyTo && { replyTo: mail.replyTo }),
    });
  }
}
