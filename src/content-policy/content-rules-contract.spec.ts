import { readFileSync } from 'fs';
import { resolve } from 'path';
import { BADGES } from '../../prisma/seed-badges';
import { CATEGORIES } from '../../prisma/seed-categories';
import { MAP_ASSETS } from '../../prisma/seed-media';
import { SUPPORTED_LOCALES } from '../i18n/locale';
import { POLICY_CODES, checkContent } from './content-policy';
import {
  CONTENT_RULES_CONTRACT_PATH,
  POLICY_LABELS,
  POLICY_RULE_OF,
  TASHKIL_MARKS,
  contentRulesContract,
  contentRulesContractText,
} from './content-rules-contract';
import { TERMS } from './lexicon';
import { canonicalCountry, isBlockedRegion } from './palestine';
import { hasTashkil } from './policy-text';
import { QURAN_TEXT_PATH, quranIndex } from './quran-corpus';

const ROOT = resolve(__dirname, '../..');

describe('contracts/content-rules.json', () => {
  it('is the file the constants write', () => {
    expect(
      readFileSync(resolve(ROOT, CONTENT_RULES_CONTRACT_PATH), 'utf8'),
    ).toBe(contentRulesContractText());
  });

  it('gives every finding its rule and a line in each language', () => {
    const { codes } = contentRulesContract().error;
    expect(Object.keys(codes)).toEqual([...POLICY_CODES]);
    for (const code of POLICY_CODES) {
      expect(codes[code].rule).toBe(POLICY_RULE_OF[code]);
      for (const locale of SUPPORTED_LOCALES)
        expect(POLICY_LABELS[code][locale].trim()).not.toBe('');
    }
    for (const term of TERMS) expect(POLICY_RULE_OF[term.code]).toBe(term.rule);
  });

  it('names Palestine and the codes that become it', () => {
    const { palestine } = contentRulesContract();
    expect(palestine.country).toBe('PS');
    expect(palestine.names).toEqual({ ar: 'فلسطين', en: 'Palestine' });
    for (const [from, to] of Object.entries(palestine.countryAliases)) {
      expect(canonicalCountry(from)).toBe(to);
      expect(canonicalCountry(from.toLowerCase())).toBe(to);
    }
    for (const id of palestine.blockedRegionIds)
      expect(isBlockedRegion(id)).toBe(true);
    expect(isBlockedRegion(`${palestine.blockedRegionPrefix}TA`)).toBe(true);
    expect(isBlockedRegion(palestine.country)).toBe(false);
  });

  it('lists every mark the Quran text is written with', () => {
    const listed = new Set(TASHKIL_MARKS);
    for (const mark of TASHKIL_MARKS)
      expect(hasTashkil(String.fromCodePoint(mark))).toBe(true);
    const text = readFileSync(resolve(ROOT, QURAN_TEXT_PATH), 'utf8');
    const used = new Set(
      [...text.matchAll(/\p{M}/gu)].map((m) => m[0].codePointAt(0)!),
    );
    expect([...used].filter((mark) => !listed.has(mark))).toEqual([]);
  });
});

describe('what the seeds put in a database', () => {
  it('draws Palestine on the maps of its region, and no map draws the land otherwise', () => {
    for (const map of MAP_ASSETS)
      expect(Object.keys(map.regions).filter(isBlockedRegion)).toEqual([]);
    for (const slug of ['world', 'arab-world']) {
      const map = MAP_ASSETS.find((m) => m.slug === slug)!;
      expect((map.regions as Record<string, unknown>).PS).toEqual({
        nameAr: 'فلسطين',
        nameEn: 'Palestine',
      });
    }
  });

  it('has no badge and no category the rules are certain about', () => {
    const index = quranIndex();
    const certain = (...texts: string[]) =>
      checkContent({ tags: texts }, index).blocked.map((hit) => hit.term);
    for (const badge of BADGES)
      expect(
        certain(
          badge.slug,
          badge.nameAr,
          badge.nameEn,
          badge.descriptionAr,
          badge.descriptionEn,
          badge.icon,
        ),
      ).toEqual([]);
    for (const category of CATEGORIES)
      expect(certain(JSON.stringify(category))).toEqual([]);
    expect(BADGES.map((badge) => badge.slug)).toEqual(
      expect.not.arrayContaining(['coptic-christmas', 'valentine']),
    );
  });
});
