import {
  getCountries,
  getCountryCallingCode,
  isSupportedCountry,
  parsePhoneNumberFromString,
  type CountryCode,
} from 'libphonenumber-js/max';
import {
  COUNTRY_ALIASES,
  PALESTINE,
  canonicalCountry,
  palestineName,
} from '../../content-policy/palestine';

export interface MobileNumber {
  /** E.164, e.g. `+201001234567`. */
  e164: string;
  /** ISO 3166-1 alpha-2 region the number belongs to. */
  country: string;
}

// A code can only reach a handset. Some plans (the US one) cannot tell a
// mobile from a landline, so that undecided kind is let through.
const MOBILE_TYPES = new Set(['MOBILE', 'FIXED_LINE_OR_MOBILE']);

/** The country Lamma keeps for a code: Palestine for any code that names its land otherwise. */
function countryCode(raw: string | undefined): CountryCode | undefined {
  const code = canonicalCountry((raw ?? '').trim());
  return isSupportedCountry(code) ? code : undefined;
}

/**
 * The numbering plans a number of `country` may follow. Palestine's mobiles
 * are dialled under two calling codes (+970 and +972) and Lamma knows one
 * country for both.
 */
function plansOf(
  country: CountryCode | undefined,
): (CountryCode | undefined)[] {
  const others = Object.keys(COUNTRY_ALIASES).filter(
    (code): code is CountryCode =>
      COUNTRY_ALIASES[code] === country && isSupportedCountry(code),
  );
  return [country, ...others];
}

/**
 * Reads a mobile number as a person types it: with `+`, with the `00` prefix,
 * in national form or in Arabic-Indic digits. A number without a country code
 * is read in `defaultCountry`. Null for anything that is not a valid mobile.
 */
export function parseMobile(
  input: string,
  defaultCountry?: string,
): MobileNumber | null {
  if (typeof input !== 'string' || !input.trim()) return null;
  for (const plan of plansOf(countryCode(defaultCountry))) {
    const parsed = parsePhoneNumberFromString(input.trim(), plan);
    if (!parsed || !parsed.country || !parsed.isValid()) continue;
    const type = parsed.getType();
    if (!type || !MOBILE_TYPES.has(type)) continue;
    return { e164: parsed.number, country: canonicalCountry(parsed.country) };
  }
  return null;
}

/** Where a number typed without its country code is read when every country is open. */
export const DEFAULT_PHONE_COUNTRY = 'EG';

/**
 * The allow-list of countries from its comma-separated setting, in the order
 * given; the first one reads a number typed without its country code. `*`
 * opens every country, with {@link DEFAULT_PHONE_COUNTRY} first.
 */
export function phoneCountries(raw: string | undefined): string[] {
  if (raw?.trim() === '*') {
    return [
      DEFAULT_PHONE_COUNTRY,
      ...getCountries().filter(
        (code) => code !== DEFAULT_PHONE_COUNTRY && !(code in COUNTRY_ALIASES),
      ),
    ];
  }
  const seen = new Set<string>();
  for (const part of (raw ?? '').split(',')) {
    const code = countryCode(part);
    if (code) seen.add(code);
  }
  return [...seen];
}

export interface DialCountry {
  /** ISO 3166-1 alpha-2. */
  code: string;
  /** `+` and the country calling code, e.g. `+20`. */
  dialCode: string;
  /** The region's name in the requested language. */
  name: string;
}

/** The countries for a picker, named in `locale` and sorted by that name. */
export function dialCountries(codes: string[], locale: string): DialCountry[] {
  const names = new Intl.DisplayNames([locale, 'en'], { type: 'region' });
  const collator = new Intl.Collator(locale);
  return codes
    .filter(
      (code): code is CountryCode =>
        isSupportedCountry(code) && !(code in COUNTRY_ALIASES),
    )
    .map((code) => ({
      code,
      dialCode: `+${getCountryCallingCode(code)}`,
      name:
        code === PALESTINE ? palestineName(locale) : (names.of(code) ?? code),
    }))
    .sort((a, b) => collator.compare(a.name, b.name));
}

/** For logs: the country code and the last four digits, e.g. `+20******4567`. */
export function maskPhone(e164: string): string {
  if (e164.length <= 7) return '*'.repeat(e164.length);
  return `${e164.slice(0, 3)}${'*'.repeat(e164.length - 7)}${e164.slice(-4)}`;
}
