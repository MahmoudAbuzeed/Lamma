import { PolicyHit, PolicyResult } from './content-policy';
import {
  policyFlags,
  policyNotes,
  policyReport,
  refusedViolations,
  violationOf,
} from './policy-report';

const named: PolicyHit = {
  rule: 'palestine',
  level: 'block',
  code: 'israel_named',
  path: 'items[0].prompt.text',
  itemId: 'a',
  term: 'إسرائيل',
};
const god: PolicyHit = {
  rule: 'religion',
  level: 'block',
  code: 'other_god',
  path: 'title',
  term: 'زيوس',
};
const church: PolicyHit = {
  rule: 'religion',
  level: 'review',
  code: 'other_religion',
  path: 'items[1].explanation',
  itemId: 'b',
  term: 'كنيسة',
};
const misquote: PolicyHit = {
  rule: 'ayah',
  level: 'review',
  code: 'ayah_unmatched',
  path: 'items[2].explanation',
  itemId: 'c',
};
const mixed: PolicyHit = { ...misquote, code: 'ayah_mixed_choices' };

const resultOf = (
  blocked: PolicyHit[],
  review: PolicyHit[] = [],
): PolicyResult => ({ blocked, review, changes: [], quotes: [] });

describe('the report of a quiz under the content rules', () => {
  it('gives each finding its rule, its place and a line to read', () => {
    expect(violationOf(named)).toEqual({
      rule: 'palestine',
      code: 'israel_named',
      path: 'items[0].prompt.text',
      itemId: 'a',
      term: 'إسرائيل',
      message:
        'items[0].prompt.text (a): names Israel: Lamma knows Palestine only («إسرائيل»)',
    });
    expect(violationOf(mixed)).toEqual({
      rule: 'ayah',
      code: 'ayah_mixed_choices',
      path: 'items[2].explanation',
      itemId: 'c',
      message: expect.stringContaining('make every choice a real ayah'),
    });
    expect(Object.keys(violationOf(god))).not.toContain('itemId');
  });

  it('keeps what is certain apart from what a reviewer judges', () => {
    const change = { path: 'p', before: 'a', after: 'b' };
    const report = policyReport({
      ...resultOf([named, god], [church]),
      changes: [change],
    });
    expect(report.violations.map((v) => v.code)).toEqual([
      'israel_named',
      'other_god',
    ]);
    expect(report.notes.map((v) => v.code)).toEqual(['other_religion']);
    expect(report.ayahs).toEqual([change]);
  });

  it('always refuses a quiz that names Israel', () => {
    const report = policyReport(resultOf([named, god], [church]));
    expect(refusedViolations(report, true).map((v) => v.code)).toEqual([
      'israel_named',
    ]);
    expect(refusedViolations(report, false).map((v) => v.code)).toEqual([
      'israel_named',
      'other_god',
    ]);
    expect(
      refusedViolations(policyReport(resultOf([], [church])), false),
    ).toEqual([]);
  });

  it('flags for the admins what is certain and what misquotes the Quran', () => {
    const now = new Date('2026-12-05T10:00:00Z');
    const notes = (blocked: PolicyHit[], review: PolicyHit[] = []) =>
      policyNotes(policyReport(resultOf(blocked, review)), now);
    expect(notes([god]).checkedAt).toBe('2026-12-05T10:00:00.000Z');
    expect(policyFlags(notes([god]))).toBe(true);
    expect(policyFlags(notes([], [misquote]))).toBe(true);
    expect(policyFlags(notes([], [church, mixed]))).toBe(false);
    expect(policyFlags(notes([]))).toBe(false);
    // The column is free JSON: older rows hold other shapes.
    for (const stored of [null, undefined, 'x', 3, {}, { violations: 'x' }])
      expect(policyFlags(stored)).toBe(false);
    // Stored and read back.
    expect(policyFlags(JSON.parse(JSON.stringify(notes([named]))))).toBe(true);
  });
});
