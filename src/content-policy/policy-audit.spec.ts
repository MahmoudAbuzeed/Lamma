import type { PolicyHit, PolicyResult } from './content-policy';
import { AuditSubject, auditPlan, svgProblems } from './policy-audit';

const hit = (level: PolicyHit['level']): PolicyHit => ({
  rule: 'religion',
  level,
  code: level === 'block' ? 'other_god' : 'other_religion',
  path: 'items[0].prompt.text',
  itemId: 'i1',
});
const found = (
  over: Partial<PolicyResult> = {},
): Pick<PolicyResult, 'blocked' | 'review' | 'changes' | 'quotes'> => ({
  blocked: [],
  review: [],
  changes: [],
  quotes: [],
  ...over,
});
const change = {
  path: 'items[0].prompt.text',
  itemId: 'i1',
  before: 'a',
  after: 'b',
};
const options = { promptVersion: 2, unlist: false, vowel: false };
const NOTHING = {
  remove: false,
  stale: false,
  note: false,
  unlist: false,
  vowel: false,
};

describe('auditPlan', () => {
  it('only reports a catalogue quiz: its files and the seed own it', () => {
    const subject: AuditSubject = { kind: 'catalogue', isPublic: true };
    expect(
      auditPlan(
        subject,
        found({ blocked: [hit('block')], changes: [change] }),
        { ...options, unlist: true, vowel: true },
      ),
    ).toEqual(NOTHING);
  });

  describe('a generated quiz', () => {
    const shelf = (over: Partial<AuditSubject> = {}): AuditSubject => ({
      kind: 'ai_shelf',
      isPublic: false,
      verdict: 'pass',
      promptVersion: 2,
      ...over,
    });

    it('is removed for a certain finding', () => {
      expect(
        auditPlan(shelf(), found({ blocked: [hit('block')] }), options),
      ).toEqual({ ...NOTHING, remove: true });
    });

    it('is dealt no more when written before the rules, or when the guard would refuse it today', () => {
      const stale = { ...NOTHING, stale: true };
      expect(auditPlan(shelf({ promptVersion: 1 }), found(), options)).toEqual(
        stale,
      );
      expect(
        auditPlan(shelf({ promptVersion: undefined }), found(), options),
      ).toEqual(stale);
      expect(
        auditPlan(shelf(), found({ review: [hit('review')] }), options),
      ).toEqual(stale);
      expect(
        auditPlan(
          shelf(),
          found({ quotes: [{ path: 'items[0].prompt.text' }] }),
          options,
        ),
      ).toEqual(stale);
    });

    it('is left alone when clean and current, or already out of the packs', () => {
      expect(auditPlan(shelf(), found(), options)).toEqual(NOTHING);
      expect(
        auditPlan(
          shelf({ verdict: 'stale', promptVersion: 1 }),
          found(),
          options,
        ),
      ).toEqual(NOTHING);
    });
  });

  describe("a player's quiz", () => {
    const player = (isPublic = true): AuditSubject => ({
      kind: 'player',
      isPublic,
    });

    it('gets the findings into the admins notes and nothing more by default', () => {
      expect(
        auditPlan(
          player(),
          found({ blocked: [hit('block')], changes: [change] }),
          options,
        ),
      ).toEqual({ ...NOTHING, note: true });
      expect(
        auditPlan(player(), found({ review: [hit('review')] }), options),
      ).toEqual({ ...NOTHING, note: true });
      expect(auditPlan(player(), found(), options)).toEqual(NOTHING);
    });

    it('leaves the public lists only when asked, for a certain finding, when it is in them', () => {
      const asked = { ...options, unlist: true };
      expect(
        auditPlan(player(), found({ blocked: [hit('block')] }), asked),
      ).toEqual({ ...NOTHING, note: true, unlist: true });
      expect(
        auditPlan(player(false), found({ blocked: [hit('block')] }), asked),
      ).toEqual({ ...NOTHING, note: true });
      expect(
        auditPlan(player(), found({ review: [hit('review')] }), asked),
      ).toEqual({ ...NOTHING, note: true });
    });

    it('gets its tashkil only when asked', () => {
      expect(
        auditPlan(player(), found({ changes: [change] }), {
          ...options,
          vowel: true,
        }),
      ).toEqual({ ...NOTHING, vowel: true });
    });
  });
});

describe('svgProblems', () => {
  it('finds a region id and the name, in attributes and in labels', () => {
    expect(
      svgProblems(
        '<svg><path id="EG" d="M0 0"/><path id="IL" class="land ISR" d="M1 1"/><g data-code="IL-TA"/><text>Israel</text><title>إسرائيل</title></svg>',
      ),
    ).toEqual([
      'region IL',
      'region land ISR',
      'region IL-TA',
      'name «Israel»',
      'name «إسرائيل»',
    ]);
  });

  it('finds nothing in a map of Palestine', () => {
    expect(
      svgProblems(
        '<svg><path id="PS" name="Palestine" d="M0 0"/><path id="JO" d="M1 1"/><text>فلسطين</text><path id="ML" class="mali"/></svg>',
      ),
    ).toEqual([]);
  });
});
