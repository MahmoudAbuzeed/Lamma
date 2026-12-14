/**
 * Sends one real sign-in code through PhoneCodeService on the channel the environment sets up:
 * SMS (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_SMS_FROM) or WhatsApp
 * (WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_OTP_TEMPLATE and its optional
 * settings). With both set up WhatsApp carries it unless PHONE_CODE_CHANNEL names the other.
 * Needs no database or Redis.
 *   TS_NODE_PROJECT=tsconfig.seed.json node --env-file=.env -r ts-node/register \
 *     tools/smoke-phone-code.ts +201001234567 [ar-EG|ar|en]
 * The provider charges for the message. The code in it opens nothing: it is stored nowhere.
 * A ✓ says the provider took the message, not that it arrived: an operator may still drop a
 * text, and a number without WhatsApp is taken too, so look at the phone. Run it once per
 * language: each has its own text, and on WhatsApp its own template.
 */
import { ConfigService } from '@nestjs/config';
import { sixDigits } from '../src/auth/otp';
import { parseMobile } from '../src/common/utils/phone';
import { toLocale } from '../src/i18n';
import { PhoneCodeService } from '../src/phone-code/phone-code.service';

const PROVIDERS = {
  sms: ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_SMS_FROM'],
  whatsapp: [
    'WHATSAPP_ACCESS_TOKEN',
    'WHATSAPP_PHONE_NUMBER_ID',
    'WHATSAPP_OTP_TEMPLATE',
  ],
};

async function main() {
  const [to, locale = 'ar-EG'] = process.argv.slice(2);
  if (!to) {
    throw new Error('usage: smoke-phone-code.ts <+number> [ar-EG|ar|en]');
  }
  const number = parseMobile(to);
  if (!number) {
    throw new Error(`${to} is not a mobile number in international form`);
  }
  const ready = Object.values(PROVIDERS).some((keys) =>
    keys.every((key) => process.env[key]),
  );
  if (!ready) {
    throw new Error(
      `set ${PROVIDERS.sms.join(', ')} (SMS) or ${PROVIDERS.whatsapp.join(', ')} (WhatsApp) first: this would only log`,
    );
  }

  const codes = new PhoneCodeService(new ConfigService());
  const code = sixDigits();
  const outcome = await codes.send({
    to: number.e164,
    code,
    locale: toLocale(locale),
  });
  if (outcome !== 'sent') {
    throw new Error(
      `PHONE_CODE_CHANNEL names ${codes.channel}, and its provider is not set up`,
    );
  }
  console.log(
    `✓ ${codes.channel} took a ${toLocale(locale)} message for ${number.e164}; it should show ${code}`,
  );
}

main().catch((err: unknown) => {
  console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
