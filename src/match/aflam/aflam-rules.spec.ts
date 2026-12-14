import { JsonSchemaService } from '../../common/schema/json-schema.service';
import {
  AFLAM_MODE_SLUG,
  OFFICIAL_MODES,
  mergeRules,
} from '../../mode/mode-rules';
import {
  ACT_SECONDS_RANGE,
  TARGET_SCORE_RANGE,
  aflamOptionErrors,
  withAflamOptions,
} from './aflam-rules';

const AFLAM = mergeRules(
  OFFICIAL_MODES.find((m) => m.slug === AFLAM_MODE_SLUG)!.rules,
);

describe('aflamOptionErrors', () => {
  it('accepts nothing, nulls and the edges of each range', () => {
    expect(aflamOptionErrors({})).toEqual([]);
    expect(aflamOptionErrors({ targetScore: null, actSeconds: null })).toEqual(
      [],
    );
    for (const targetScore of [TARGET_SCORE_RANGE.min, TARGET_SCORE_RANGE.max])
      for (const actSeconds of [ACT_SECONDS_RANGE.min, ACT_SECONDS_RANGE.max])
        expect(aflamOptionErrors({ targetScore, actSeconds })).toEqual([]);
  });

  it.each([
    [{ targetScore: 2 }, 'targetScore'],
    [{ targetScore: 31 }, 'targetScore'],
    [{ targetScore: 5.5 }, 'targetScore'],
    [{ targetScore: '10' as unknown as number }, 'targetScore'],
    [{ actSeconds: 29 }, 'actSeconds'],
    [{ actSeconds: 301 }, 'actSeconds'],
    [{ actSeconds: NaN }, 'actSeconds'],
  ])('refuses %j', (options, field) => {
    const errors = aflamOptionErrors(options);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(field);
  });

  it('names every bad option', () => {
    expect(aflamOptionErrors({ targetScore: 0, actSeconds: 1 })).toHaveLength(
      2,
    );
  });
});

describe('withAflamOptions', () => {
  it('returns the same rules when nothing is chosen', () => {
    expect(withAflamOptions(AFLAM, {})).toBe(AFLAM);
    expect(
      withAflamOptions(AFLAM, {
        targetScore: AFLAM.aflam.targetScore,
        actSeconds: null,
      }),
    ).toBe(AFLAM);
  });

  it('replaces the target and the stage time, and nothing else', () => {
    const r = withAflamOptions(AFLAM, { targetScore: 5, actSeconds: 90 });
    expect(r.aflam).toEqual({ ...AFLAM.aflam, targetScore: 5, actSeconds: 90 });
    expect({ ...r, aflam: AFLAM.aflam }).toEqual(AFLAM);
    expect(AFLAM.aflam.targetScore).toBe(10);
  });

  it('leaves every other mode alone', () => {
    const classic = mergeRules();
    expect(withAflamOptions(classic, { targetScore: 5 })).toBe(classic);
  });

  it('stays inside the rules schema at both ends of each range', () => {
    const schema = new JsonSchemaService();
    for (const targetScore of [TARGET_SCORE_RANGE.min, TARGET_SCORE_RANGE.max])
      for (const actSeconds of [ACT_SECONDS_RANGE.min, ACT_SECONDS_RANGE.max])
        expect(
          schema.validate(
            'mode-rules',
            withAflamOptions(AFLAM, { targetScore, actSeconds }),
          ),
        ).toEqual([]);
  });
});
