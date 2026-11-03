import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  DEFAULT_MATCH,
  editDistance,
  hashKey,
  keysFor,
  matchTyped,
  normalize,
} from './normalize';

interface Vector {
  id: string;
  input: string;
  canonical: string;
  aliases?: string[];
  opts?: Partial<typeof DEFAULT_MATCH>;
  expect: boolean;
}

const vectors = JSON.parse(
  readFileSync(resolve(__dirname, '../../contracts/vectors.json'), 'utf8'),
) as { cases: Vector[] };

describe('answer-match vectors', () => {
  for (const v of vectors.cases) {
    it(v.id, () => {
      const res = matchTyped(
        v.input,
        { canonical: v.canonical, aliases: v.aliases },
        { ...DEFAULT_MATCH, ...(v.opts ?? {}) },
      );
      expect(res.matched).toBe(v.expect);
    });
  }
});

describe('normalize', () => {
  it('folds Arabic letter variants', () => {
    expect(normalize('أإآٱ')).toBe('اااا');
    expect(normalize('ة')).toBe('ه');
    expect(normalize('ى')).toBe('ي');
  });
  it('keeps the article when the rest is too short', () => {
    expect(normalize('ال')).toBe('ال');
  });
  it('is idempotent', () => {
    const once = normalize('The Gödfather, Part II!');
    expect(normalize(once)).toBe(once);
  });
  it('keysFor dedupes', () => {
    expect(
      keysFor({ canonical: 'Cairo', aliases: ['cairo', 'CAIRO', ''] }),
    ).toEqual(['cairo']);
  });
  it('editDistance handles transpositions and caps', () => {
    expect(editDistance('london', 'lodnon', 1)).toBe(1);
    expect(editDistance('london', 'lndn', 1)).toBeGreaterThan(1);
  });
  it('hashKey is salted', () => {
    expect(hashKey('cairo', 'a')).not.toBe(hashKey('cairo', 'b'));
    expect(hashKey('cairo', 'a')).toHaveLength(64);
  });
});
