import { checkContent } from '../content-policy/content-policy';
import { quranIndex } from '../content-policy/quran-corpus';
import {
  DRAWER_POINTS_MAX,
  DOODLES_A_GAME,
  DOODLE_MS,
  DOODLE_SIDE,
  dealDoodles,
  dealWords,
  doodlePoints,
  doodles,
  drawTurns,
  drawWord,
  drawWords,
  guessPoints,
  judgeDrawGuess,
  letterCounts,
  readInk,
  sheetOf,
  sheetSvg,
  type InkOp,
} from './draw';
import { keysFor } from '../answer-match/normalize';

/** A seeded generator, so a failure can be run again. */
function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

describe('the words', () => {
  const words = [...drawWords(), ...drawWords('masri')];

  it('of an extra set stay out of the game, and are enough for a long one', () => {
    const masri = drawWords('masri');
    expect(drawWords().some((w) => w.set)).toBe(false);
    for (const level of [1, 2, 3])
      expect(
        masri.filter((w) => w.level === level).length,
      ).toBeGreaterThanOrEqual(18);
    const deal = dealWords(12, 3, new Map(), seeded(7), masri);
    for (const id of deal.flat()) expect(drawWord(id)!.set).toBe('masri');
  });

  it('are enough of each level, each once, in both languages', () => {
    expect(new Set(words.map((w) => w.id)).size).toBe(words.length);
    for (const level of [1, 2, 3])
      expect(
        words.filter((w) => w.level === level).length,
      ).toBeGreaterThanOrEqual(40);
    for (const w of words) {
      expect(w.ar).toMatch(/[؀-ۿ]/);
      expect(w.en).toMatch(/^[a-zA-Z' -]+$/);
      expect(judgeDrawGuess(w.ar, w)).toBe('right');
      expect(judgeDrawGuess(w.en, w)).toBe('right');
    }
  });

  it('pass the content rules', () => {
    for (const w of words)
      expect(
        checkContent(
          { title: [w.ar, w.en, ...w.aliases].join(' | ') },
          quranIndex(),
        ).blocked,
      ).toEqual([]);
  });

  it('tell the guessers only how long they are', () => {
    expect(letterCounts('قوس قزح')).toEqual([3, 3]);
    expect(letterCounts('قطة')).toEqual([3]);
  });
});

describe('a guess', () => {
  const cat = drawWord('cat')!;
  const giraffe = drawWord('giraffe')!;

  it('is right in either language, by any name, with a typo in a long word', () => {
    for (const t of ['قطة', 'قطه', 'القطة', 'قط', 'cat', 'a Cat'])
      expect(judgeDrawGuess(t, cat)).toBe('right');
    expect(judgeDrawGuess('زارافة', giraffe)).toBe('right');
  });

  it('is right inside a longer text, so the room never reads the word', () => {
    expect(judgeDrawGuess('دي قطة!', cat)).toBe('right');
    expect(judgeDrawGuess('it is a cat', cat)).toBe('right');
    expect(judgeDrawGuess('برج إيفل ده', drawWord('eiffel-tower')!)).toBe(
      'right',
    );
  });

  it('is close a letter or two away, and wrong past that', () => {
    expect(judgeDrawGuess('girafs', giraffe)).toBe('close');
    expect(judgeDrawGuess('فيل', giraffe)).toBe('wrong');
    expect(judgeDrawGuess('', giraffe)).toBe('wrong');
    expect(judgeDrawGuess('!!', giraffe)).toBe('wrong');
    // Three letters are too few to call anything near.
    expect(judgeDrawGuess('بط', cat)).toBe('wrong');
  });

  it('earns less the later it comes, and never nothing', () => {
    expect([0, 1, 2, 3, 9].map(guessPoints)).toEqual([3, 2, 1, 1, 1]);
    expect(DRAWER_POINTS_MAX).toBe(3);
  });
});

describe('the turns of a room', () => {
  it('give everyone the same number of drawings', () => {
    expect(drawTurns(4, 2)).toBe(4);
    expect(drawTurns(8, 3)).toBe(9);
    expect(drawTurns(8, 12)).toBe(12);
    for (let n = 2; n <= 20; n++) expect(drawTurns(8, n) % n).toBe(0);
  });

  it('deal each a word and a spare of the same level, none twice', () => {
    const deal = dealWords(12, 3, new Map(), seeded(7));
    expect(deal).toHaveLength(12);
    expect(new Set(deal.flat()).size).toBe(24);
    const levels = deal.map(([a, b]) => {
      expect(drawWord(a)!.level).toBe(drawWord(b)!.level);
      return drawWord(a)!.level;
    });
    expect(levels).toEqual([1, 1, 1, 2, 2, 2, 2, 2, 2, 3, 3, 3]);
  });

  it('start with the words the players have met least', () => {
    const easy = drawWords().filter((w) => w.level === 1);
    const fresh = easy.slice(0, 4).map((w) => w.id);
    const seen = new Map(
      easy.filter((w) => !fresh.includes(w.id)).map((w) => [w.id, 1]),
    );
    expect(dealWords(2, 2, seen, seeded(3)).flat().sort()).toEqual(
      [...fresh].sort(),
    );
  });
});

describe('the ink', () => {
  const line = (id: number, ...p: number[]) => ({ id, c: 0, w: 1, p });

  it('is read only when every number is on the sheet', () => {
    expect(readInk({ lines: [line(1, 0, 0, 1000, 1000)] })).toEqual({
      lines: [line(1, 0, 0, 1000, 1000)],
    });
    expect(readInk({ undo: true })).toEqual({ undo: true });
    expect(readInk({ clear: true })).toEqual({ clear: true });
    for (const lines of [
      undefined,
      [],
      'x',
      [null],
      [line(1, 0)],
      [line(1, 0, 0, 1)],
      [line(1, -1, 0)],
      [line(1, 0, 1001)],
      [line(1, 0.5, 0)],
      [line(1, NaN, 0)],
      [{ ...line(1, 0, 0), c: 8 }],
      [{ ...line(1, 0, 0), w: 3 }],
      [{ ...line(1, 0, 0), id: '1' }],
      Array.from({ length: 9 }, (_, i) => line(i, 0, 0)),
      [line(1, ...new Array<number>(602).fill(0))],
    ])
      expect(readInk({ lines })).toBeNull();
  });

  it('keeps nothing of a line but what it is made of', () => {
    const op = readInk({ lines: [{ ...line(1, 0, 0), evil: '<script>' }] });
    expect(op).toEqual({ lines: [line(1, 0, 0)] });
  });

  it('joins the pieces of a line, and takes back a whole one', () => {
    const ops: InkOp[] = [
      { lines: [line(1, 0, 0)] },
      { lines: [line(1, 5, 5), line(2, 9, 9)] },
      { undo: true },
    ];
    expect(sheetOf(ops)).toEqual([line(1, 0, 0, 5, 5)]);
    expect(sheetOf([...ops, { clear: true }])).toEqual([]);
    expect(sheetOf([{ undo: true }])).toEqual([]);
    // The ops are left as they were: they are read again at the next reconnect.
    expect(ops[0]).toEqual({ lines: [line(1, 0, 0)] });
  });

  it('becomes a picture, a dot included', () => {
    const svg = sheetSvg([
      line(1, 5, 5),
      { id: 2, c: 7, w: 2, p: [1, 2, 3, 4] },
    ]);
    expect(svg).toContain('d="M5 5L5 5" stroke="#1b1b1b" stroke-width="18"');
    expect(svg).toContain('d="M1 2L3 4" stroke="#ffffff" stroke-width="42"');
  });
});

describe('the doodles', () => {
  it('are of known words and stay on their sheet', () => {
    const all = doodles();
    expect(new Set(all.map((d) => d.id)).size).toBe(all.length);
    expect(new Set(all.map((d) => d.word)).size).toBeGreaterThanOrEqual(150);
    for (const d of all) {
      expect(drawWord(d.word)).toBeDefined();
      for (const l of d.lines) {
        expect(l.length % 2).toBe(0);
        expect(l.every((v) => v >= 0 && v <= DOODLE_SIDE)).toBe(true);
      }
    }
  });

  it('never share a name within the answers of another of the same game by chance', () => {
    // Two words may share a name («شنطة»), never all of them.
    const all = drawWords();
    for (const a of all)
      for (const b of all)
        if (a.id < b.id)
          expect(
            keysFor({ canonical: a.ar }).some((k) =>
              keysFor({ canonical: b.ar }).includes(k),
            ),
          ).toBe(false);
  });

  it('come ten to a game, of ten words, easy first, the unmet before the rest', () => {
    const game = dealDoodles(new Map(), seeded(5));
    expect(game).toHaveLength(DOODLES_A_GAME);
    expect(new Set(game.map((d) => d.word)).size).toBe(DOODLES_A_GAME);
    const levels = game.map((d) => drawWord(d.word)!.level);
    expect(levels).toEqual([...levels].sort((a, b) => a - b));
    const fresh = game.map((d) => d.id);
    const seen = new Map(
      doodles()
        .filter((d) => !fresh.includes(d.id))
        .map((d) => [d.id, 1]),
    );
    expect(
      dealDoodles(seen, seeded(9))
        .map((d) => d.id)
        .sort(),
    ).toEqual([...fresh].sort());
  });

  it('pay more the sooner they are named', () => {
    expect(doodlePoints(0)).toBe(100);
    expect(doodlePoints(DOODLE_MS / 2)).toBe(70);
    expect(doodlePoints(DOODLE_MS * 2)).toBe(40);
    expect(doodlePoints(-5)).toBe(100);
  });
});
