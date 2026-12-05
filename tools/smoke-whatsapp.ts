/**
 * Sends one real sign-in code over WhatsApp through PhoneCodeService with the settings in the
 * environment (WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_OTP_TEMPLATE, and the
 * optional WHATSAPP_OTP_LANG_AR, WHATSAPP_OTP_LANG_EN, WHATSAPP_GRAPH_VERSION). Needs no
 * database or Redis.
 *   TS_NODE_PROJECT=tsconfig.seed.json node --env-file=.env -r ts-node/register \
 *     tools/smoke-whatsapp.ts +201001234567 [ar-EG|ar|en]
 * Meta charges for the message. The code in it opens nothing: it is stored nowhere.
 * A ✓ says Meta took the message, not that it arrived: a number without WhatsApp is taken
 * too, so look at the phone. Run it once per language, since each is its own template.
 */
import { ConfigService } from '@nestjs/config';
import { sixDigits } from '../src/auth/otp';
import { parseMobile } from '../src/common/utils/phone';
import { toLocale } from '../src/i18n';
import { PhoneCodeService } from '../src/phone-code/phone-code.service';

const REQUIRED = [
  'WHATSAPP_ACCESS_TOKEN',
  'WHATSAPP_PHONE_NUMBER_ID',
  'WHATSAPP_OTP_TEMPLATE',
];

async function main() {
  const [to, locale = 'ar-EG'] = process.argv.slice(2);
  if (!to) {
    throw new Error('usage: smoke-whatsapp.ts <+number> [ar-EG|ar|en]');
  }
  const number = parseMobile(to);
  if (!number) {
    throw new Error(`${to} is not a mobile number in international form`);
  }
  const missing = REQUIRED.filter((key) => !process.env[key]);
  if (missing.length) {
    throw new Error(`set ${missing.join(', ')} first: this would only log`);
  }

  const codes = new PhoneCodeService(new ConfigService());
  const code = sixDigits();
  const outcome = await codes.send({
    to: number.e164,
    code,
    locale: toLocale(locale),
  });
  if (outcome !== 'sent') throw new Error('no provider took the message');
  console.log(
    `✓ ${codes.channel} took a ${toLocale(locale)} message for ${number.e164}; it should show ${code}`,
  );
}

main().catch((err: unknown) => {
  console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
