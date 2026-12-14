import { defineMessages } from '../translator';

/**
 * Text messages. Each one is paid for per part: 70 characters once it holds
 * Arabic, 160 in plain Latin, so a line that grows past that costs double.
 * Egypt's operators also turn away a code with no sender named in its text.
 */
export const sms = defineMessages({
  sign_in_code: {
    'ar-EG': 'لمّة: كود الدخول {code}. شغال {mins} دقايق. ما تقولوش لحد.',
    ar: 'لمّة: رمز الدخول {code}. صالح لمدة {mins} دقائق. لا تشاركه مع أحد.',
    en: 'Lamma: your sign-in code is {code}. It works for {mins} minutes. Do not share it.',
  },
});
