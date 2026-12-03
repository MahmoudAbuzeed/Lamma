/**
 * Sends real mail through MailService with the mail settings in the environment
 * (RESEND_API_KEY or SMTP_*, MAIL_FROM, APP_LINK_BASE). Needs no database or Redis.
 *   TS_NODE_PROJECT=tsconfig.seed.json node --env-file=.env -r ts-node/register \
 *     tools/smoke-mail.ts you@example.com [ar-EG|ar|en] [otp|welcome|reset|changed|locked|deleted|all]
 * One verification-code mail by default; `all` sends every mail a player can get, to look
 * at them in a real mail app. Their pictures load from APP_LINK_BASE, so that host must
 * be public and already serve `site/mail/`.
 * Before the domain is verified at Resend, MAIL_FROM=onboarding@resend.dev delivers only to
 * the Resend account's own address.
 */
import { ConfigService } from '@nestjs/config';
import { MailService, canReceiveMail } from '../src/mail/mail.service';

const NAME = 'Lamma';

async function main() {
  const [to, locale = 'ar-EG', kind = 'otp'] = process.argv.slice(2);
  if (!to) {
    throw new Error('usage: smoke-mail.ts <to> [ar-EG|ar|en] [kind|all]');
  }
  if (!canReceiveMail(to)) {
    throw new Error(`${to} cannot receive mail; MailService only logs it`);
  }
  if (!process.env.RESEND_API_KEY && !process.env.SMTP_HOST) {
    throw new Error(
      'set RESEND_API_KEY (or SMTP_HOST) first: this would only log',
    );
  }
  const mail = new MailService(new ConfigService());
  const send: Record<string, () => Promise<void>> = {
    otp: () => mail.sendOtpEmail(to, NAME, '123456', locale),
    welcome: () => mail.sendWelcomeEmail(to, NAME, locale),
    reset: () => mail.sendPasswordResetCodeEmail(to, NAME, '654321', locale),
    changed: () => mail.sendPasswordChangedEmail(to, NAME, locale),
    locked: () =>
      mail.sendAccountLockedEmail(
        to,
        NAME,
        { attempts: 5, minutes: 15 },
        locale,
      ),
    deleted: () => mail.sendAccountDeletedEmail(to, NAME, locale),
  };
  const kinds = kind === 'all' ? Object.keys(send) : [kind];
  const unknown = kinds.filter((k) => !send[k]);
  if (unknown.length) {
    throw new Error(
      `no such mail: ${unknown.join(', ')} (have ${Object.keys(send).join(', ')}, all)`,
    );
  }
  for (const k of kinds) {
    await send[k]();
    console.log(`✓ sent the ${locale} ${k} mail to ${to}`);
  }
}

main().catch((err: unknown) => {
  console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
