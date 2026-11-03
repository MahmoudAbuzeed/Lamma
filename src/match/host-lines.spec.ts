import { SUPPORTED_LOCALES } from '../i18n';
import { HOST_LINES, HostMoment, hostLine } from './host-lines';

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
});
