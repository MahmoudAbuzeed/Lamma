import { loadCatalog } from '../catalog/catalog';
import { checkContent } from '../content-policy/content-policy';
import { quranIndex } from '../content-policy/quran-corpus';
import { repoRoot } from '../common/utils/repo-root';
import {
  revealFor,
  sanitizeDocument,
  validateDocumentSemantics,
} from '../quiz/quiz-document';
import {
  cairoInstant,
  nightAt,
  nightOpensAt,
  riddleDocument,
  riddlePoints,
  riddleSeasons,
} from './riddles';

describe('the riddles in the image', () => {
  const root = repoRoot(__dirname);
  const assets = new Set(
    loadCatalog(root).flatMap((e) => (e.doc.media ?? []).map((m) => m.assetId)),
  );

  it.each(riddleSeasons(root).map((s) => [s.slug, s] as const))(
    '%s has thirty nights that can each be played',
    (_, season) => {
      expect(season.nights.map((n) => n.night)).toEqual(
        Array.from({ length: 30 }, (_x, i) => i + 1),
      );
      expect(new Set(season.nights.map((n) => n.answer)).size).toBe(30);
      for (const n of season.nights) {
        const doc = riddleDocument(season, n);
        expect({
          n: n.night,
          problems: validateDocumentSemantics(doc),
        }).toEqual({ n: n.night, problems: [] });
        if (n.kind === 'where') expect(n.point).toBeDefined();
        else {
          expect(new Set(n.options).size).toBe(4);
          expect(n.options).toContain(n.answer);
        }
        // A picture has to be one the catalogue puts in the bucket.
        if (n.kind === 'verse') {
          expect(n.text!.split('\n')).toHaveLength(4);
          expect(n.fact).toBeTruthy();
          expect(n.emoji).toBeTruthy();
          // The answer is not given away in the riddle itself.
          const bare = n.answer.replace(/^ال/, '');
          expect({ n: n.night, told: n.text!.includes(bare) }).toEqual({
            n: n.night,
            told: false,
          });
        } else expect(assets).toContain(n.asset);
      }
    },
  );

  it('follows the content rules', () => {
    for (const season of riddleSeasons(root))
      for (const n of season.nights) {
        const res = checkContent(
          {
            title: season.title,
            description: n.fact,
            doc: riddleDocument(season, n),
          },
          quranIndex(),
        );
        expect({ n: n.night, hits: [...res.blocked, ...res.review] }).toEqual({
          n: n.night,
          hits: [],
        });
      }
  });

  it('sends a night with no trace of its answer', () => {
    const [season] = riddleSeasons(root);
    for (const n of season.nights) {
      const sent = JSON.stringify(sanitizeDocument(riddleDocument(season, n)));
      expect(sent).not.toContain('correct');
      expect(sent).not.toContain('explanation');
      if (n.kind === 'where') expect(sent).not.toContain(n.answer);
    }
    // And the right choice is not always in the same place.
    const places = season.nights
      .filter((n) => n.options)
      .map(
        (n) =>
          (
            revealFor(riddleDocument(season, n).items[0]) as {
              optionId: string;
            }
          ).optionId,
      );
    expect(new Set(places).size).toBe(4);
  });
});

describe('the nights', () => {
  it('open at seven in the evening in Cairo, summer time or not', () => {
    expect(cairoInstant('2027-02-08', 0, 19).toISOString()).toBe(
      '2027-02-08T17:00:00.000Z',
    );
    expect(cairoInstant('2027-07-08', 0, 19).toISOString()).toBe(
      '2027-07-08T16:00:00.000Z',
    );
    expect(nightOpensAt('2027-02-27', 3).toISOString()).toBe(
      '2027-03-01T17:00:00.000Z',
    );
  });

  it('follow one another, with a before and an after', () => {
    const at = (iso: string) => nightAt('2027-02-08', 30, new Date(iso));
    expect(at('2027-02-08T16:59:59Z')).toBe(0);
    expect(at('2027-02-08T17:00:00Z')).toBe(1);
    expect(at('2027-02-09T16:59:59Z')).toBe(1);
    expect(at('2027-03-09T17:00:00Z')).toBe(30);
    expect(at('2027-03-10T17:00:00Z')).toBe(31);
    expect(at('2027-06-01T00:00:00Z')).toBe(31);
  });
});

describe('the points', () => {
  const on = { closeness: 1, latencyMs: 0, late: false };
  it('give a right riddle its hundred, and half of it a night late', () => {
    expect(riddlePoints('verse', { ...on, latencyMs: 999_999 })).toBe(100);
    expect(riddlePoints('verse', { ...on, late: true })).toBe(50);
    expect(riddlePoints('verse', { ...on, closeness: 0 })).toBe(0);
  });
  it('fall as the picture shows, never under half', () => {
    expect(riddlePoints('hidden', on)).toBe(100);
    expect(riddlePoints('hidden', { ...on, latencyMs: 10_000 })).toBe(75);
    expect(riddlePoints('hidden', { ...on, latencyMs: 60_000 })).toBe(50);
  });
  it('follow how near the pin is', () => {
    expect(riddlePoints('where', { ...on, closeness: 0.42 })).toBe(42);
    expect(riddlePoints('where', { ...on, closeness: 0.001 })).toBe(1);
  });
});
