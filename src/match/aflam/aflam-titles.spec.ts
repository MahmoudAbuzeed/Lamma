import { normalize } from '../../answer-match/normalize';
import { checkContent } from '../../content-policy/content-policy';
import { quranIndex } from '../../content-policy/quran-corpus';
import { AflamTitles, aflamTitles, readAflamTitles } from './aflam-titles';
import type { AflamTitle } from './aflam.types';
import { TITLE_LENGTH, cleanText, hintOf } from './aflam-turns';

describe('content/aflam/titles.json', () => {
  const titles = readAflamTitles();

  it('holds enough titles of every level to fill a long game', () => {
    expect(titles.length).toBeGreaterThanOrEqual(400);
    for (const level of ['EASY', 'MEDIUM', 'HARD'])
      expect(titles.filter((t) => t.level === level).length).toBeGreaterThan(
        60,
      );
  });

  it('gives every title an id of its own and the fields the game reads', () => {
    expect(new Set(titles.map((t) => t.id)).size).toBe(titles.length);
    const bad = titles.filter(
      (t) =>
        !/^af\d{3}$/.test(t.id) ||
        !['film', 'play', 'series'].includes(t.kind) ||
        !['arab', 'foreign'].includes(t.origin) ||
        !['EASY', 'MEDIUM', 'HARD'].includes(t.level) ||
        Object.keys(t).some(
          (k) =>
            !['id', 'title', 'aliases', 'kind', 'origin', 'level'].includes(k),
        ),
    );
    expect(bad).toEqual([]);
  });

  it('writes titles clean, short enough to act and to type', () => {
    const bad = titles.filter(
      (t) =>
        t.title !== cleanText(t.title) ||
        t.title.length < TITLE_LENGTH.min ||
        t.title.length > TITLE_LENGTH.max ||
        hintOf(t).words > 8 ||
        (t.aliases ?? []).some((a) => !a || a !== cleanText(a)),
    );
    expect(bad).toEqual([]);
  });

  it('never lists a title twice, however it is spelled', () => {
    const seen = new Map<string, string>();
    const twice: string[] = [];
    for (const t of titles) {
      const key = normalize(t.title);
      if (seen.has(key)) twice.push(`${seen.get(key)} = ${t.id} ${t.title}`);
      seen.set(key, t.id);
    }
    expect(twice).toEqual([]);
  });

  it('holds nothing the content rules refuse or leave to a reader', () => {
    const index = quranIndex();
    const hits = titles.flatMap((t) => {
      const res = checkContent(
        { title: [t.title, ...(t.aliases ?? [])].join(' / ') },
        index,
      );
      return [...res.blocked, ...res.review].map(
        (hit) => `${t.id} ${t.title}: ${hit.code}`,
      );
    });
    expect(hits).toEqual([]);
  });
});

describe('AflamTitles', () => {
  const entry = (id: string, level: AflamTitle['level']): AflamTitle => ({
    id,
    title: `Title ${id}`,
    kind: 'film',
    origin: 'arab',
    level,
  });
  const list = new AflamTitles([
    entry('e1', 'EASY'),
    entry('e2', 'EASY'),
    entry('m1', 'MEDIUM'),
    entry('m2', 'MEDIUM'),
    entry('h1', 'HARD'),
  ]);
  const ids = (xs: AflamTitle[]) => xs.map((x) => x.id);
  const first = () => 0;

  it('finds a title by its id', () => {
    expect(list.size).toBe(5);
    expect(list.byId('m1')?.title).toBe('Title m1');
    expect(list.byId('nope')).toBe(null);
  });

  it('finds the entry a typed title names, however it is spelled', () => {
    const arabic = new AflamTitles([
      { ...entry('a1', 'EASY'), title: 'إسماعيلية رايح جاي' },
      { ...entry('a2', 'EASY'), title: 'The Godfather' },
    ]);
    expect(arabic.named('اسماعيليه  رايح جاى')?.id).toBe('a1');
    expect(arabic.named('GODFATHER')?.id).toBe('a2');
    expect(arabic.named('فيلم تاني')).toBe(null);
  });

  it('offers the wanted level first, then the nearest', () => {
    expect(ids(list.suggest({ level: 'EASY', n: 2 })).sort()).toEqual([
      'e1',
      'e2',
    ]);
    expect(
      ids(list.suggest({ level: 'HARD', n: 3, rng: first })).slice(0, 1),
    ).toEqual(['h1']);
    const four = ids(list.suggest({ level: 'HARD', n: 4 }));
    expect(four[0]).toBe('h1');
    expect(four.slice(1, 3).sort()).toEqual(['m1', 'm2']);
    expect(four[3]).toMatch(/^e/);
  });

  it('leaves out what the room has seen while anything else is left', () => {
    const out = ids(
      list.suggest({ level: 'EASY', n: 4, exclude: ['e1', 'm1', 'm2'] }),
    );
    expect(out.slice(0, 2).sort()).toEqual(['e2', 'h1']);
    expect(out[2]).toBe('e1');
    expect(out[3]).toMatch(/^m[12]$/);
  });

  it('never offers more than it has, nor the same title twice', () => {
    const out = ids(list.suggest({ level: 'MEDIUM', n: 50 }));
    expect([...out].sort()).toEqual(['e1', 'e2', 'h1', 'm1', 'm2']);
    expect(list.suggest({ level: 'MEDIUM', n: 0 })).toEqual([]);
  });

  it('shuffles inside a level with the generator it is given', () => {
    const last = () => 0.999;
    expect(ids(list.suggest({ level: 'EASY', n: 2, rng: first }))).not.toEqual(
      ids(list.suggest({ level: 'EASY', n: 2, rng: last })),
    );
  });

  it('reads the list of the repository once', () => {
    expect(aflamTitles()).toBe(aflamTitles());
    expect(aflamTitles().size).toBe(readAflamTitles().length);
  });
});
