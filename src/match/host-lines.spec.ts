import { SUPPORTED_LOCALES } from '../i18n';
import { HOST_LINES, HostMoment, hostLine, SPEED_LINES } from './host-lines';

const MOMENTS: HostMoment[] = [
  'start',
  'correct',
  'wrong',
  'streak',
  'nobody',
  'leaderboard',
  'podium',
  'last_place',
];

describe('host lines', () => {
  it('has at least two variants for every locale and moment', () => {
    for (const locale of SUPPORTED_LOCALES) {
      for (const moment of MOMENTS) {
        expect(HOST_LINES[locale][moment].length).toBeGreaterThanOrEqual(2);
        for (const line of HOST_LINES[locale][moment])
          expect(line.trim()).not.toBe('');
      }
    }
  });

  it('substitutes every placeholder', () => {
    const vars = { name: 'X', streak: 3, leader: 'L', winner: 'W' };
    for (const locale of SUPPORTED_LOCALES) {
      for (const moment of MOMENTS) {
        for (let i = 0; i < 20; i++) {
          expect(hostLine(locale, moment, vars)).not.toMatch(/\{\w+\}/);
          expect(hostLine(locale, moment, vars, true)).not.toMatch(/\{\w+\}/);
        }
      }
    }
  });

  it('serves fusha to the legacy Gulf tag and Egyptian to unknown locales', () => {
    expect(HOST_LINES.ar.start).toContain(hostLine('ar-SA', 'start'));
    expect(HOST_LINES['ar-EG'].start).toContain(hostLine('xx', 'start'));
    expect(
      HOST_LINES.en.podium.map((l) => l.replace('{winner}', 'W')),
    ).toContain(hostLine('en-GB', 'podium', { winner: 'W' }));
  });

  it('talks about speed only where speed scores', () => {
    const vars = { name: 'X' };
    for (const locale of SUPPORTED_LOCALES) {
      const speedy = new Set(
        [...SPEED_LINES[locale].start, ...SPEED_LINES[locale].correct].map(
          (l) => l.replace('{name}', 'X'),
        ),
      );
      const heard = new Set<string>();
      for (let i = 0; i < 200; i++) {
        expect(speedy.has(hostLine(locale, 'start', vars))).toBe(false);
        expect(speedy.has(hostLine(locale, 'correct', vars))).toBe(false);
        heard.add(hostLine(locale, 'start', vars, true));
        heard.add(hostLine(locale, 'correct', vars, true));
      }
      expect([...speedy].every((l) => heard.has(l))).toBe(true);
    }
  });

  it('keeps names away from words that give a gender', () => {
    // Egyptian and fusha forms that would only fit a man.
    const masculine =
      /(?:^|[\s،.!؟])(جاب|شاطر|سابقكم|ولع|متقدم|كسب|هتكسب|جيبوله|أصاب|سبقكم|متألق|فاز|ستفوز|له)(?=$|[\s،.!؟])/;
    for (const locale of ['ar-EG', 'ar'] as const)
      for (const lines of [
        ...Object.values(HOST_LINES[locale]),
        ...Object.values(SPEED_LINES[locale]),
      ])
        for (const line of lines)
          if (/\{(name|leader|winner)\}/.test(line))
            expect(line).not.toMatch(masculine);
  });
});
