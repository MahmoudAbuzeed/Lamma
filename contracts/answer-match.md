# Typed-answer matching specification (v1)

Applies to every answer typed, handwritten or spoken. The server implementation is
`src/answer-match/normalize.ts`; the mobile app ports it to Dart for instant on-device
feedback. Both must pass every case in `contracts/vectors.json` (CI runs them here; the
mobile repo runs the same file in its tests).

## normalize(text, options)

Options (defaults): `stripArticle` true, `unifyHamza` true, `foldTaaMarbuta` true,
`foldAlefMaqsura` true. A quiz may override them in `settings.typedMatching`.

1. Unicode NFKC (also folds full-width digits and presentation forms).
2. Remove tashkeel U+064B–U+0652, superscript alef U+0670, tatweel U+0640.
3. Fold alef variants آ أ إ ٱ → ا.
4. If `foldTaaMarbuta`: ة → ه. If `foldAlefMaqsura`: ى → ي. If `unifyHamza`: ؤ → و, ئ → ي.
5. Arabic-Indic (٠–٩) and Persian (۰–۹) digits → ASCII digits.
6. Lowercase; NFD then strip combining marks (Latin diacritics).
7. Apostrophe-like characters (' ’ ʼ ‘ ` ´) are removed; every other punctuation or
   symbol character (Unicode categories P and S) → space.
8. Collapse whitespace, trim.
9. If `stripArticle`: for Arabic text remove a leading "ال" only when at least two
   characters follow it in the same word; for Latin text remove one leading article from
   `the, a, an, el, al, la, le, les, los, las, il, lo, der, die, das`.
10. Trim.

The function is idempotent: `normalize(normalize(x)) === normalize(x)`.

## match(input, spec, options)

`spec = { canonical, aliases[] }`. Keys = normalized canonical and aliases (deduplicated,
empty removed). The input matches when its normalized form equals a key. When `fuzzy` is
on, and both the input and the key are at least 5 characters, a Damerau-Levenshtein
(optimal string alignment) distance of 1 also matches. Fuzzy is off by default.

## Delivery to clients

Published versions carry `answerKeys[itemId]` = salted SHA-256 hex of each key
(`sha256(salt + ":" + key)`), with the per-version `salt`. The client normalizes the
player's input with the quiz's options, hashes it the same way, and compares. Slider and
point-on-map answers are never hashed; use `POST /quizzes/:id/check` for those, or wait
for the play result. In Showdown and live matches the server is authoritative and the
client sends the raw text.
