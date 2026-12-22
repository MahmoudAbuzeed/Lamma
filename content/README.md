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
- the format cannot change (make a new slug instead);
- what admins changed in the admin pages is applied over the files (below).

### Questions changed in the admin pages

Admins find any catalogue question in the admin pages (`/admin/lamma/questions`), rewrite it or
take it out, and undo either. The files are never touched: each change is a
`CatalogQuestionEdit` row in that database (by slug and item id), applied at once (the quiz's next
version is published) and again by the seed on every start, so it outlives deploys. A question
keeps its id and its pictures; a change that would keep the quiz from seeding is refused, as are
words the content rules refuse, and a sign for a reader's judgement needs the admin to confirm
it (the row keeps it like `policy-kept.json` does).

When the files move on, the seed still applies every change it can (`chooseSeedEntry` in
`src/catalog/question-edits.ts`): an edit whose words a new question in the files now uses is set
aside and logged, and the admin pages mark it; a removal always stays. A change to a question that
left the files does nothing. The deploy's check (`npm run db:catalog:verify`) compares a bank
with the same result, so admin changes never read as a stale seed. To make a change part of the files, write it into `quiz.json` (or
`exclude` it in `content/bank/topics.json` for a bank) and undo it in the admin pages.

Facts must be certain and stable: no "current coach", no disputed claims, no invented quotes.

## The content rules

Three rules hold for every quiz in the catalogue, for what players publish and for what the AI
writes (`src/content-policy`):

1. **Religion is Islam only.** No question about another religion, its scripture, saints,
   feasts or worship, and none about another god or a mythology; no choice or explanation names
   one either. A church, a temple or the Vatican may appear as a place (where Notre-Dame stands,
   the smallest state), never as a subject of belief. Festive days that are not Islamic
   (Christmas, Easter, Halloween, Valentine's Day, carnival) are not a subject.
2. **An ayah of the Quran is written with its tashkil**, word for word as `content/quran`
   has it (the Tanzil Simple Plain text; see its README). Write it inside «» with the surah and
   ayah after it: `قال تعالى: «إِنَّا أَعْطَيْنَاكَ الْكَوْثَرَ» (الكوثر: 1)`. Never paraphrase an ayah as a
   quote and never invent verse-like wording: in a multiple-choice question whose choices are
   ayahs, every choice is a real ayah.
3. **Palestine only.** Israel is never named: no question, choice, explanation, title, tag, flag
   emoji or map region (`IL`, `ISR`, `IL-…`), and no question that needs it to be a state or
   implies it (its leaders, army, currency, the wars named from its side). The land is Palestine
   (`PS`) and its cities are Palestinian cities. The Quran's «بني إسرائيل» stands.

```bash
npm run content:policy                      # the whole catalogue: certain hits, signs to judge, ayahs without tashkil
npm run content:policy -- --list all <slug> # every finding of one quiz, with its text
npm run content:policy -- --list open       # only what the catalogue check would refuse (no reader kept it, or an ayah is off)
npm run content:policy -- --fix             # write the tashkil into the quizzes made by hand
```

`catalogProblems` runs the same check, so `npx jest src/catalog` and the seed both fail on:
- a **certain** hit (a word that breaks a rule wherever it stands): reword or replace the item;
- an ayah that is **not as the mushaf writes it**, a quote given as Quran that is not one, or a
  citation naming the wrong surah or ayah: fix the text (these can never be waved through);
- a **sign to judge** (a word that may or may not break a rule: «معبد», «كاتدرائية», «أسطورة»,
  «العبرية») that no reader has kept.

A reader keeps a sign in `content/bank/policy-kept.json`, by slug and item id (`quiz` for the
title, description and tags), with the signs kept and why:

```json
"egypt-history": { "q5": { "hits": ["other_religion:ومعبدها"], "why": "a queen known by where her monument stands" } }
```

An entry that keeps nothing (the item was reworded or left) fails the check too, so the list
never outlives what it was written for. `content:bank assemble` writes the entries of the banks
from the readers' verdicts; the entries of the quizzes made by hand are written by hand.

## Question banks (topics)

A quiz with `drawCount` is a question bank: `doc.items` is a pool of questions, and a player
gets one round of `drawCount` of them each time they play, never the same question more than 3
times (`src/quiz/bank-draw.ts`). The seed adds the tags `topic`, which is how the app lists them,
and `party`, which offers them to parties. In a room the level the host picks chooses the round's
questions (`contracts/difficulty.md`), so every level of a topic needs its own depth: the target
is 500 easy, 500 medium and 500 hard per topic, raised by 500 a level each phase.

```json
{ "title": "…", "lang": "ar-EG", "format": "MULTIPLE_CHOICE", "category": "science", "subcategory": "space",
  "difficulty": "MEDIUM", "status": "EDITOR_PICK", "drawCount": 10,
  "doc": { "version": 1, "format": "MULTIPLE_CHOICE",
    "settings": { "defaultInput": "mcq", "allowedInputs": ["mcq"], "shuffleOptions": true },
    "items": [ … ] } }
```

What `bankProblems` (`src/catalog/catalog.ts`) asks of one:
- `MULTIPLE_CHOICE`, every item an `mcq`, no `extra` items;
- a question is text, or a picture (`prompt.kind: "image"`, its question in `prompt.text`) with
  text options; at most 15% of each level are pictures, no picture is shown twice, and every
  picture in `media.json` is shown by a question;
- `drawCount` from 5 to 20, and at least 31 questions (the Daily Dose and AI packs pick quizzes of
  up to 30, and must never pick a bank);
- every item has a `difficulty`, and each level (easy, medium, hard; expert counts as hard) holds
  at least 10% of the pool: a round is 40% easy, 40% medium and 20% hard while the pool allows
  (a `premium` pack is excused: its rounds are filled from the nearest level);
- no `shuffleItems` (a round is asked easy to hard) and no question asked twice.

Keep item ids stable when a bank grows or is rewritten: players' history is kept per item id, so
a question whose id changes counts as a new one, and a removed id is forgotten. A bank's pool may
pass 500 questions: the schema's cap is checked a hundred items at a time, since a round is all
the app ever receives.

A bank's pictures are not in git. Its `media.json` holds each picture's record: the Commons file
(`commons`), the upload it was checked on (`version`, `sha1`), `license`, `author`, `credit`,
`page`, and `alt` (what it shows, for reviewers only), plus the size of its renditions once they
are made. The asset id is `cat-commons-<hash of the file name>`, so one flag serves every topic.

```bash
npm run content:media -- build  [slug…]   # 800 px and thumbnail webp from that exact upload → .data/catalog-media
npm run content:media -- upload [slug…]   # into the media store: the local one by default,
                                          # the bucket with MEDIA_DRIVER=s3 and the S3_* keys
```

`upload` skips files already there at the same size. Run it against the production bucket, with
your own AWS credentials, before deploying a catalogue that names new pictures: the seed writes
the pictures' rows and never touches storage for a bank. Locally, `build` then `upload` (no
S3 keys) puts them in `.data/media` for the dev server.

### Building the banks

The banks are built by `npm run content:bank` (`tools/content/build-bank.ts`) from
`content/bank/topics.json`: each topic with its title, category and eight subtopics. Writers and
checkers work from briefs the tool makes and leave their files in `.data/bank` (not in git).

```bash
npm run content:bank -- briefs            # a writer's brief per subtopic → .data/bank/jobs/w
npm run content:bank -- prepare-check     # questions without their key for a checker → jobs/c
npm run content:bank -- prepare-strict    # a second review for topics marked "strict" → jobs/s
npm run content:bank -- prepare-level     # how many players would know each kept question → jobs/l
npm run content:bank -- prepare-policy    # a reading against the content rules of what passed → jobs/p
npm run content:bank -- prepare-repeats   # one fact asked twice, across all topics → jobs/r
npm run content:bank -- assemble          # content/catalog/<slug>/ for topics with 300+
npm run content:bank -- topup --per-level 500   # one-level briefs up to 500 a level
npm run content:bank -- sample --n 15 --level hard
npm run content:bank -- backup --label <phase>-<step>   # .data/bank → ~/Backups/lamma-bank
```

Picture questions, for the topics whose `pictures` names the kinds that fit (flags, landmarks,
animals, paintings…; `share` of each level, 10% by default):

```bash
npm run content:bank -- image-briefs --per-level 500   # writers propose subject, search words, question → jobs/i
npm run content:bank -- fetch-candidates               # up to 3 free Commons pictures each, and a sheet → .data/bank/img
npm run content:bank -- prepare-image-check            # a checker looks at the sheet, picks one, answers → jobs/ic
```

The picture checker chooses the candidate that shows the subject clearly, answers from it, and
flags a picture that gives its answer away (a caption, a sign) or breaks a rule: Israel's flag or
map, another religion's figure or scene, a depiction of a prophet or a companion, nudity, alcohol,
a living person. Only free licences (public domain, CC0, CC BY, CC BY-SA) are fetched. The text of
a picture question then goes through the same content-rule readings as any question.

A question is kept when a checker who did not see the key picked the same option and was sure,
nobody flagged it, and a reviewer who saw the key agreed; on a `strict` topic a second reviewer
must agree too. Then the content rules: a question with a certain hit is dropped by the tool,
one with a sign to judge waits for a reader's verdict (`prepare-policy`), and a topic marked
`"policy": true` is read whole. Every recognised ayah is vowelled as the question is assembled.
The same question, or the same answer asked in nearly the same words, is kept
once across all topics; so are two questions a reader of `prepare-repeats` marked as one fact
(the newer goes, never one that ships). An item id is a hash of the question's text (of its text
and answer for a picture question), so `assemble` can run again after a topic grows without
moving the ids of its older questions.

**Levels.** A writer's brief asks for one level and shows three questions of the topic a reader
judged of that level. Every checker and `prepare-level` reader also says how many Egyptian
players who like the topic would know the answer (most, some, few: easy, medium, hard). The
writer's level stands unless that reading is two levels away; then a harder reading is used as
it is, and an easier one moves the question one level only (HARD read as EASY plays MEDIUM),
since readers overrate what most players know. The
`assemble` report shows the moves (`moved`).

**What ships stays.** `assemble` never drops a question that is in `content/catalog`, so no
player's history is lost; only `exclude` takes one out, and the report names any shipped
question left out (`left`). `assemble --per-level N` trims only new questions, to N a level.
`topup --per-level N` writes briefs for what each level lacks, spread over the subtopics of the
topic and of the topics folded into it, with room for what the checks drop; a gap larger than a
round of briefs (60 questions a brief) takes another `topup` once the round is checked.
`assemble --no-new-pictures` fills from checked text while preserving shipped pictures; new
picture candidates remain in reserve for a later media upload.
`"full": ["HARD"]` on a topic stops briefs for a level that has run out of new facts.

A new topic is read once more, whole, before it is assembled (`assemble --out <dir>` first, then
every question with its answer and fact). The checks miss two things: a checker shares a
writer's blind spots (a transfer told backwards passed both), and writers of neighbouring
subtopics ask the same fact in different words, which the repeat rule does not see. A question
found this way goes into `exclude` with its reason; a fact is corrected in the writer's file; a
reworded question is a new question and goes through `prepare-check` again.

Two more keys in `topics.json`:
- `"into": "<slug>"` on a topic folds its questions into another topic, for a subject too thin to
  reach 300 on its own (the Champions League, the Premier League and La Liga make one topic).
- `"exclude": { "<item id>": "why" }` drops a question a reader found wrong after the checks.
  At the manifest root it applies to every topic. On a bank topic it applies only to that
  bank, including folded source topics, so a duplicate copy can be removed while its
  original shipped copy keeps its ID and history elsewhere.
- `"retired": true` takes a whole topic out (Greek mythology, under the content rules). The
  topic stays in the file: its questions still count as repeats, so a twin of one of them in
  another topic does not come back unchecked. Its folder under `content/catalog` is deleted,
  and a migration marks its quiz `REMOVED` (the seed never removes a quiz).
- `"policy": true` has every question of the topic read against the content rules, not only
  those with a sign (topics that sit close to the rules: ancient Egypt, Ramadan and the feasts).
- `"kept": "why"` keeps a sign to judge in the topic's own title, description or tags.

The rule that decides what counts as a repeat must stay as it is once questions are checked: a
change brings back questions no checker has seen, and `assemble` holds a topic until they are.

Shipped status belongs to an ID in its actual bank. A fresh batch in another topic cannot
inherit it by using the same ID. Assembly stops before writing a bank if an unexcluded
shipped ID is missing; both catalogue tests and the seed reject IDs shared by topic banks.
A text-similarity match between two already shipped IDs keeps both pending an explicit
exclusion; it cannot silently delete history. Confirmed legacy repeats are removed by a
reasoned bank exclusion. The matching rules for fresh questions stay the same.
