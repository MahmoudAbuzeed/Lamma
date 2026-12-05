import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { normalize } from '../answer-match/normalize';
import { hasTashkil, stripMarks } from './policy-text';
import { QURAN_TEXT_CREDIT, QURAN_TEXT_PATH, quranIndex } from './quran-corpus';

const ROOT = resolve(__dirname, '../..');
const SHA_256 =
  '99e5c6c43076f63aa81f9f22e5017dce477ee6d912bfb2a6b57c0c7931f4edfc';

describe('the Quran text', () => {
  const raw = readFileSync(resolve(ROOT, QURAN_TEXT_PATH));
  const index = quranIndex();

  it('is the copy that was fetched, licence block included', () => {
    expect(createHash('sha256').update(raw).digest('hex')).toBe(SHA_256);
    const text = raw.toString('utf8');
    expect(text).toContain('Tanzil Quran Text (Simple Plain, Version 1.1)');
    expect(text).toContain(
      'PLEASE DO NOT REMOVE OR CHANGE THIS COPYRIGHT BLOCK',
    );
    expect(
      readFileSync(resolve(ROOT, 'content/quran/README.md'), 'utf8'),
    ).toContain(SHA_256);
  });

  it('holds every ayah of the mushaf', () => {
    expect(index.ayahs).toBe(6236);
    expect(index.words).toHaveLength(77800);
    expect(index.surah[0]).toBe(1);
    expect(index.surah[index.words.length - 1]).toBe(114);
    expect(index.ayah[index.words.length - 1]).toBe(6);
    expect(new Set(index.surah).size).toBe(114);
  });

  it('keeps the basmala only where it is an ayah', () => {
    // 1:1 and inside 27:30; the line that opens every other surah is dropped.
    expect(index.byPair.get('بسم الله')).toHaveLength(3);
    const at = index.surah.indexOf(2);
    expect(stripMarks(index.words[at])).toBe('الم');
    expect(index.ayah[at]).toBe(1);
    expect(index.oneWordAyahs.has(at)).toBe(true);
    expect(index.oneWordAyahs.size).toBe(28);
  });

  it('carries no mark the answer normalizer does not strip', () => {
    const marks = new Set<number>();
    for (const word of index.words)
      for (const char of word) {
        const code = char.codePointAt(0)!;
        if (/\p{M}/u.test(char) || code === 0x640) marks.add(code);
      }
    expect([...marks].sort((a, b) => a - b)).toEqual([
      0x64b, 0x64c, 0x64d, 0x64e, 0x64f, 0x650, 0x651, 0x652, 0x670,
    ]);
    // So a vowelled ayah keeps its item id and a typed answer still matches.
    for (const word of index.words)
      if (normalize(word) !== normalize(stripMarks(word)))
        throw new Error(
          `the normalizer reads «${word}» otherwise with its marks`,
        );
  });

  it('is vowelled all through', () => {
    const bare = index.words.filter((word) => !hasTashkil(word));
    // The letters that open some surahs are written without marks.
    expect(bare.length).toBeLessThan(40);
    for (const word of bare) expect(word.length).toBeLessThanOrEqual(5);
  });

  it('is built once', () => {
    expect(quranIndex()).toBe(index);
  });

  it('names its source as the licence asks', () => {
    expect(QURAN_TEXT_CREDIT.url).toBe('https://tanzil.net');
    expect(QURAN_TEXT_CREDIT.name).toContain('Tanzil');
    expect(QURAN_TEXT_CREDIT.license).toContain('Attribution');
  });
});
