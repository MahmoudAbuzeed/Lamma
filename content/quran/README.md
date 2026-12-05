# The Quran text

`quran-simple-plain.txt` is the Tanzil Project's Quran text, **Simple Plain, version 1.1**: modern
(imla'i) spelling with full tashkil. It is a verbatim copy, licence block included, and must stay
one: the licence (Creative Commons Attribution 3.0) allows copies and forbids changes.

| | |
|---|---|
| Source | https://tanzil.net/download/ |
| Options | Quran text "Simple Plain"; output "Text (with aya numbers)"; no pause marks, sajdah signs or rub-el-hizb signs |
| Request | `https://tanzil.net/pub/download/index.php?quranType=simple-plain&outType=txt-2&agree=true` |
| Fetched | 2026-12-05 |
| SHA-256 | `99e5c6c43076f63aa81f9f22e5017dce477ee6d912bfb2a6b57c0c7931f4edfc` |
| Shape | 6,236 lines `surah|ayah|text`, then the licence block |

What uses it: `src/content-policy` recognises an ayah quoted in a question, a choice, an answer or
an explanation and writes it with the tashkil of this text (`ayah.ts`, loaded by
`quran-corpus.ts`). The catalogue check, the bank tool and the publish path all go through it.

Why this edition and no other:
- Its only marks are U+064B..U+0652 and U+0670. The answer normalizer
  (`src/answer-match/normalize.ts`) strips exactly these, so a vowelled ayah keeps the item id of
  its bare form and typed answers still match. Uthmani text carries other marks and other
  spellings and would break both.
- "Simple" (not Plain) writes the assimilation marks of recitation («مِن رَّبِّهِمْ»), so a quoted
  fragment could begin with a stray shadda. Plain writes «مِنْ رَبِّهِمْ».

The file prefixes the basmala to the first ayah of every surah except 1 and 9; the index drops
that prefix in memory. A spec (`src/content-policy/quran-corpus.spec.ts`) holds the checksum, the
ayah count and the mark inventory.

The licence asks that the source be named with a link to tanzil.net wherever the text is used:
the terms page (`src/app-link/app-link.legal.ts`) and `contracts/content-rules.json` (for the
app's credits) carry it.

To update: fetch the same request again, replace the file, and update the checksum here and in
the spec. Check https://tanzil.net/updates/ for what changed.
