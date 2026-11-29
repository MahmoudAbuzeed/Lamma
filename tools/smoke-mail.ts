/**
 * Sends one real verification-code mail through MailService with the mail settings in the
 * environment (RESEND_API_KEY or SMTP_*, MAIL_FROM). Needs no database or Redis.
 *   TS_NODE_PROJECT=tsconfig.seed.json node --env-file=.env -r ts-node/register \
 *     tools/smoke-mail.ts you@example.com [ar-EG|ar|en]
 * Before the domain is verified at Resend, MAIL_FROM=onboarding@resend.dev delivers only to
 * the Resend account's own address.
 */
import { ConfigService } from '@nestjs/config';
import { MailService, canReceiveMail } from '../src/mail/mail.service';

async function main() {
  const [to, locale = 'ar-EG'] = process.argv.slice(2);
  if (!to) throw new Error('usage: smoke-mail.ts <to> [ar-EG|ar|en]');
  if (!canReceiveMail(to)) {
    throw new Error(`${to} cannot receive mail; MailService only logs it`);
  }
  if (!process.env.RESEND_API_KEY && !process.env.SMTP_HOST) {
    throw new Error(
      'set RESEND_API_KEY (or SMTP_HOST) first: this would only log',
    );
  }
  const mail = new MailService(new ConfigService());
  await mail.sendOtpEmail(to, 'Lamma', '123456', locale);
  console.log(`✓ sent a ${locale} code mail (123456) to ${to}`);
}

main().catch((err: unknown) => {
  console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
