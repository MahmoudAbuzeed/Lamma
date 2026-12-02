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
| `drawCount` | Optional: makes the quiz a question bank (below). |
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

## Question banks (topics)

A quiz with `drawCount` is a question bank: `doc.items` is a pool of questions, and a player
gets one round of `drawCount` of them each time they play, never the same question more than 3
times (`src/quiz/bank-draw.ts`). The seed adds the tag `topic`, which is how the app lists them.

```json
{ "title": "…", "lang": "ar-EG", "format": "MULTIPLE_CHOICE", "category": "science", "subcategory": "space",
  "difficulty": "MEDIUM", "status": "EDITOR_PICK", "drawCount": 10,
  "doc": { "version": 1, "format": "MULTIPLE_CHOICE",
    "settings": { "defaultInput": "mcq", "allowedInputs": ["mcq"], "shuffleOptions": true },
    "items": [ … ] } }
```

What `bankProblems` (`src/catalog/catalog.ts`) asks of one:
- `MULTIPLE_CHOICE`, every item an `mcq`, text only, no `media.json`, no `extra` items;
- `drawCount` from 5 to 20, and at least 31 questions (the Daily Dose and AI packs pick quizzes of
  up to 30, and must never pick a bank);
- every item has a `difficulty`, and each level (easy, medium, hard; expert counts as hard) holds
  at least 10% of the pool: a round is 40% easy, 40% medium and 20% hard while the pool allows;
- no `shuffleItems` (a round is asked easy to hard) and no question asked twice.

Keep item ids stable when a bank grows or is rewritten: players' history is kept per item id, so
a question whose id changes counts as a new one, and a removed id is forgotten.

### Building the banks

The banks are built by `npm run content:bank` (`tools/content/build-bank.ts`) from
`content/bank/topics.json`: each topic with its title, category and eight subtopics. Writers and
checkers work from briefs the tool makes and leave their files in `.data/bank` (not in git).

```bash
npm run content:bank -- briefs            # a writer's brief per subtopic → .data/bank/jobs/w
npm run content:bank -- prepare-check     # questions without their key for a checker → jobs/c
npm run content:bank -- prepare-strict    # a second review for topics marked "strict" → jobs/s
npm run content:bank -- assemble          # content/catalog/<slug>/quiz.json for topics with 300+
npm run content:bank -- topup             # briefs for more questions where a topic is short
npm run content:bank -- sample --n 10     # kept questions to read
```

A question is kept when a checker who did not see the key picked the same option and was sure,
nobody flagged it, and a reviewer who saw the key agreed; on a `strict` topic a second reviewer
must agree too. The same question, or the same answer asked in nearly the same words, is kept
once across all topics. An item id is a hash of the question's text, so `assemble` can run again
after a topic grows without moving the ids of its older questions.

Two more keys in `topics.json`:
- `"into": "<slug>"` on a topic folds its questions into another topic, for a subject too thin to
  reach 300 on its own (the Champions League, the Premier League and La Liga make one topic).
- `"exclude": { "<item id>": "why" }` drops a question a reader found wrong after the checks.

The rule that decides what counts as a repeat must stay as it is once questions are checked: a
change brings back questions no checker has seen, and `assemble` holds a topic until they are.
