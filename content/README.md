# The launch catalogue

The quizzes every Lamma database starts with: local, CI and production. `npm run db:seed` (and
the container on start) loads them with `prisma/seed-catalog.ts`, authored by the system account
`lamma` («لمّة»). They are the same quizzes everywhere, so a local database shows what launch shows.

The 50 golden fixtures in `contracts/fixtures` are something else: contract test data with
placeholder pictures. They are seeded only with `SEED_FIXTURES=true` (CI) or
`npm run db:seed:fixtures`; `npm run db:clean-test-content` removes them again.

## One quiz

```
content/catalog/<slug>/quiz.json    metadata and the quiz document
content/catalog/<slug>/media.json   its pictures, if any
content/media/<assetId>/            the pictures' renditions (made by the media tool, committed)
```

`quiz.json`:

| Field | |
|---|---|
| `title`, `description` | What players read. Western digits in titles («معلومات عامة 1»). |
| `lang` | `ar-EG`, `ar` or `en`. |
| `format` | A quiz format; must equal `doc.format`. |
| `category`, `subcategory` | Slugs from `prisma/seed-categories.ts`. |
| `tags` | Free tags. `party` makes it a starter pack for parties (see below). The seed adds `catalog:<slug>`. |
| `difficulty`, `status` | `status` is `LAB`, `CURATOR_PICK`, `EDITOR_PICK` or `FEATURED`, used only when the quiz is first created. |
| `cover` | Optional: the `id` of a picture in `media.json`. |
| `sources` | Where the facts come from, for reviewers. Never shown. |
| `doc` | The quiz document (`contracts/schemas/quiz-document.schema.json`) **without** `media`: the seed builds `media` from `media.json`. |

`media.json` lists pictures by the `id` the document uses:

```json
[{ "id": "flag-jp", "commons": "File:Flag of Japan.svg", "source": "", "license": "", "alt": "علم اليابان" }]
```

With `commons`, the media tool fills `source`, `page`, `license`, `author` and (for CC BY and
CC BY-SA) `credit` from Wikimedia Commons. Pictures from elsewhere need `source`, `page`,
`license` and, where the licence asks for one, `credit` written by hand. Only public domain, CC0,
CC BY, CC BY-SA, Unsplash and Pexels. The credit reaches players as `PreloadEntry.attribution`.

## Adding or changing a quiz

```bash
npx ts-node -P tsconfig.seed.json tools/content/fetch-media.ts <slug>   # pictures: download and make renditions
npx jest src/catalog                                                    # every rule a quiz must pass
npm run db:seed                                                         # into your local database
```

`catalogProblems` (`src/catalog/catalog.ts`) lists the rules: schema and semantic checks, a licence
and renditions for every picture, a credit where the licence asks, and for a party pack: CLASSIC or
MULTIPLE_CHOICE, mixed difficulty, at least half the questions without a picture (the party finale
draws from these).

What a re-seed does with a quiz that already exists:
- a changed document publishes the next version (a match already running keeps its version);
- changed metadata is updated in place;
- the status, plays, ratings and comments are never touched;
- the format cannot change (make a new slug instead).

Facts must be certain and stable: no "current coach", no disputed claims, no invented quotes.
