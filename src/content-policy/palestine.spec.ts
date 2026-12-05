import type { QuizDocument } from '../quiz/quiz-document';
import {
  BLOCKED_REGION_IDS,
  COUNTRY_ALIASES,
  PALESTINE,
  canonicalCountry,
  flagsIn,
  isBlockedRegion,
  regionProblems,
  showsBlockedFlag,
} from './palestine';

const flag = (code: string) =>
  String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));

describe('Palestine only', () => {
  it('keeps one country code for the land', () => {
    expect(PALESTINE).toBe('PS');
    expect(COUNTRY_ALIASES).toEqual({ IL: 'PS' });
    expect(canonicalCountry('IL')).toBe('PS');
    expect(canonicalCountry(' il ')).toBe('PS');
    expect(canonicalCountry('ps')).toBe('PS');
    expect(canonicalCountry('eg')).toBe('EG');
    expect(canonicalCountry(null)).toBeNull();
    expect(canonicalCountry(undefined)).toBeUndefined();
  });

  it('knows the regions a map may not carry', () => {
    for (const id of [...BLOCKED_REGION_IDS, 'il', ' isr ', 'IL-TA', 'il-jm'])
      expect(isBlockedRegion(id)).toBe(true);
    for (const id of ['PS', 'ILL', 'IT', 'IS', '', undefined, 7])
      expect(isBlockedRegion(id)).toBe(false);
  });

  it('finds them in a map quiz', () => {
    const doc = {
      regions: [{ id: 'IL' }, { id: 'PS', svgId: 'il-ta' }, { id: 'EG' }],
      items: [
        { id: 'a', regionId: 'ISR' },
        { id: 'b', regionId: 'PS' },
      ],
    } as unknown as QuizDocument;
    expect(regionProblems(doc)).toEqual([
      { path: 'regions[0].id', term: 'IL' },
      { path: 'regions[1].svgId', term: 'il-ta' },
      { path: 'items[0].regionId', itemId: 'a', term: 'ISR' },
    ]);
    expect(regionProblems({ items: [] } as unknown as QuizDocument)).toEqual(
      [],
    );
  });

  it('reads flags as a renderer pairs them', () => {
    expect(flagsIn(`علم ${flag('PS')} وعلم ${flag('EG')}`)).toEqual([
      'PS',
      'EG',
    ]);
    // Burundi then Lebanon: the letters I and L meet, and are no flag.
    expect(flagsIn(flag('BI') + flag('LB'))).toEqual(['BI', 'LB']);
    expect(showsBlockedFlag(flag('BI') + flag('LB'))).toBe(false);
    expect(showsBlockedFlag(`${flag('IL')}`)).toBe(true);
    expect(showsBlockedFlag(flag('PS'))).toBe(false);
    expect(showsBlockedFlag('no flags')).toBe(false);
  });
});
