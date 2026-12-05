/**
 * Lamma's content rules as the app reads them: `contracts/content-rules.json`
 * is this object, written by `npm run contracts:export`, and a spec holds the
 * two equal. Built from the constants the server enforces. Pure.
 */
import type { Locale } from '../i18n/locale';
import { POLICY_CODES, PolicyCode } from './content-policy';
import type { PolicyRule } from './lexicon';
import {
  BLOCKED_REGION_IDS,
  BLOCKED_REGION_PREFIX,
  COUNTRY_ALIASES,
  PALESTINE,
  PALESTINE_NAMES,
} from './palestine';
import { QURAN_TEXT_CREDIT } from './quran-corpus';

/** The rule each finding belongs to. */
export const POLICY_RULE_OF: Record<PolicyCode, PolicyRule> = {
  israel_named: 'palestine',
  israel_region: 'palestine',
  israel_implied: 'palestine',
  other_god: 'religion',
  other_feast: 'religion',
  other_scripture: 'religion',
  other_religion: 'religion',
  ayah_unmatched: 'ayah',
  ayah_ambiguous: 'ayah',
  ayah_citation: 'ayah',
  ayah_mixed_choices: 'ayah',
};

/** What the app tells a creator beside the field a finding points at. */
export const POLICY_LABELS: Record<PolicyCode, Record<Locale, string>> = {
  israel_named: {
    'ar-EG': 'لمّة ما تعرفش غير فلسطين: الاسم ده ما بيتكتبش.',
    ar: 'لمّة لا تعرف إلا فلسطين: هذا الاسم لا يُكتب.',
    en: 'Lamma knows Palestine only: this name is not written.',
  },
  israel_region: {
    'ar-EG': 'المنطقة دي ما بتترسمش على خرايط لمّة: الأرض اسمها فلسطين.',
    ar: 'هذه المنطقة لا تُرسم على خرائط لمّة: الأرض اسمها فلسطين.',
    en: "Lamma's maps do not draw this region: the land is Palestine.",
  },
  israel_implied: {
    'ar-EG': 'ممكن يخالف قاعدة «فلسطين وبس». هيتراجع.',
    ar: 'قد يخالف قاعدة «فلسطين فقط». سيُراجَع.',
    en: 'May break the Palestine-only rule. It will be reviewed.',
  },
  other_god: {
    'ar-EG': 'فيه ذكر لإله غير الله.',
    ar: 'فيه ذكر لإله غير الله.',
    en: 'Names or speaks of a god other than Allah.',
  },
  other_feast: {
    'ar-EG': 'عيد أو مناسبة مش إسلامية.',
    ar: 'عيد أو مناسبة غير إسلامية.',
    en: 'A feast or festive day that is not Islamic.',
  },
  other_scripture: {
    'ar-EG': 'كتاب مقدس لديانة تانية.',
    ar: 'كتاب مقدس لديانة أخرى.',
    en: "Another religion's scripture.",
  },
  other_religion: {
    'ar-EG': 'ممكن يكون عن ديانة غير الإسلام. هيتراجع.',
    ar: 'قد يكون عن ديانة غير الإسلام. سيُراجَع.',
    en: 'May be about a religion other than Islam. It will be reviewed.',
  },
  ayah_unmatched: {
    'ar-EG': 'مكتوب على إنه قرآن، بس مش نص المصحف.',
    ar: 'مكتوب على أنه قرآن، وليس نص المصحف.',
    en: 'Given as Quran, but not the wording of the mushaf.',
  },
  ayah_ambiguous: {
    'ar-EG': 'الكلمات دي في المصحف بأكتر من تشكيل: اكتب اسم السورة ورقم الآية.',
    ar: 'هذه الكلمات في المصحف بأكثر من تشكيل: اذكر السورة ورقم الآية.',
    en: 'These words stand in the mushaf with different vowels: name the surah and the ayah.',
  },
  ayah_citation: {
    'ar-EG': 'اسم السورة أو رقم الآية مش مكان الكلام ده.',
    ar: 'السورة أو رقم الآية المذكور ليس موضع هذه الكلمات.',
    en: 'The surah or ayah number given is not where these words stand.',
  },
  ayah_mixed_choices: {
    'ar-EG':
      'اختيار منهم آية واختيار لأ: خلّي كل الاختيارات آيات، أو ولا واحد.',
    ar: 'أحد الاختيارات آية وآخر ليس آية: اجعلها كلها آيات، أو لا تجعل أيًّا منها.',
    en: 'One choice is an ayah and another is not: make every choice a real ayah, or none.',
  },
};

/** The marks an ayah is written with (U+064B..U+0652 and U+0670): a font must draw them all. */
export const TASHKIL_MARKS: readonly number[] = [
  0x064b, 0x064c, 0x064d, 0x064e, 0x064f, 0x0650, 0x0651, 0x0652, 0x0670,
];

const codePoint = (mark: number) =>
  `U+${mark.toString(16).toUpperCase().padStart(4, '0')}`;

export function contentRulesContract() {
  return {
    $comment:
      'Written by `npm run contracts:export` from src/content-policy. Not edited by hand.',
    palestine: {
      country: PALESTINE,
      names: { ...PALESTINE_NAMES },
      countryAliases: { ...COUNTRY_ALIASES },
      blockedRegionIds: [...BLOCKED_REGION_IDS],
      blockedRegionPrefix: BLOCKED_REGION_PREFIX,
    },
    ayah: {
      marks: TASHKIL_MARKS.map(codePoint),
      source: { ...QURAN_TEXT_CREDIT },
    },
    error: {
      code: 'CONTENT_POLICY',
      status: 400,
      rules: ['palestine', 'religion', 'ayah'] satisfies PolicyRule[],
      codes: Object.fromEntries(
        POLICY_CODES.map((code) => [
          code,
          { rule: POLICY_RULE_OF[code], label: { ...POLICY_LABELS[code] } },
        ]),
      ),
    },
  };
}

export const CONTENT_RULES_CONTRACT_PATH = 'contracts/content-rules.json';

/** The file's exact text. */
export const contentRulesContractText = () =>
  `${JSON.stringify(contentRulesContract(), null, 2)}\n`;
