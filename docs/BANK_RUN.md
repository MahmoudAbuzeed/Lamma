# Question banks: phase 1 run, where it stands and how to go on

State on 2026-12-08. The bank rules themselves are in `content/README.md` ("Question banks") and
the tool's header (`tools/content/build-bank.ts`). This file is the runbook for whoever continues
phase 1, whether a person or a model.

## The goal and the owner's decisions

- Every topic reaches **500 easy, 500 medium and 500 hard** questions in phase 1. The count
  includes what already ships. Phase *k* brings each level to *k* × 500, up to phase 10.
- **Each phase runs only after Mahmoud approves it.** Phase 1 is approved and running. Phase 2
  needs his go-ahead. Before phase 3, a bank's questions must move out of its single document,
  and that is its own approved step.
- No question may repeat another, new or shipped. A shipped question is never dropped, except
  through `exclude` in `content/bank/topics.json` with its reason.
- About 10% of each level are picture questions, in the 24 topics with `pictures` in
  `topics.json`. The picture files live in S3, not git. **Mahmoud uploads them himself**
  (`npm run content:media -- upload`) before a content commit deploys.
- A topic or level where fewer than half of the new questions survive is marked `full`, and new
  topics take up the volume. This is proposed at a phase's approval, not done silently.
- **Level rule:** the writer's level stands unless a reader's "how many players know this" is
  two levels away. A harder reading is taken as it is. An easier reading moves the question one
  level only (HARD read as EASY plays MEDIUM).
- The content rules (`CLAUDE.md`, "Content rules") hold for every question.
- **Stop at 90% of the weekly usage limit:** start no new writer, checker or reader. Tell
  Mahmoud and wait.

## Where everything is

| What | Where |
|---|---|
| The work folder (briefs, outputs) | `.data/bank/`: gitignored, **on this machine only** |
| Writer briefs / outputs | `.data/bank/jobs/w/<slug>/<name>.md` → `.data/bank/raw/<slug>/<name>.json` |
| Checker briefs / outputs | `jobs/c/<slug>/<n>.md` → `check/<slug>/<n>.x.json`, `<n>.y.json` |
| Content-rule readers | `jobs/p/<slug>/<n>.md` → `policy/<slug>/<n>.out.json` (the reader replies "N M") |
| Level readers | `jobs/l/<slug>/<n>.md` → `level/…` |
| Strict second check (Quran, Seerah, prophets) | `jobs/s/<slug>/<n>.md` |
| Repeat readers | `jobs/r/<n>.md` → `repeats/<n>.out.json` |
| Picture briefs / checks | `jobs/i/<slug>/…`, `jobs/ic/<slug>/…`, previews in `img/` |
| Run notes, queue, status | `.data/bank/run/`: `README-p1.txt` (log), `p1-queue.txt` (every phase-1 writer brief in order), `status.js` |
| Backups of the work folder | `~/Backups/lamma-bank/*.tgz` (latest `phase1-wave3.tgz`); `content:bank backup --label <name>` makes one |
| Shipped banks | `content/catalog/topic-*/quiz.json` (+ `media.json` for pictures) |

`node .data/bank/run/status.js` prints, per topic: writers done/briefs, checks done, content-rule
readings done, and the shipped count (easy/medium/hard). `node .data/bank/run/status.js --todo`
lists every writer brief with no output yet.

## Status on 2026-12-08

**In the catalogue (this commit):**

| Topic | Questions (E/M/H) | Short of 500 |
|---|---|---|
| topic-general-knowledge | 1500 (500/500/500) | done |
| topic-world-landmarks | 1500 (500/500/500), 188 pictures | done; pictures not yet uploaded |
| topic-world-cup (+ egypt-national-team) | 1197 (403/352/442) | E+97, M+148, H+58 |
| topic-european-football (+ champions-league, premier-league, spanish-football) | 1385 (493/404/488) | E+7, M+96, H+12 |

**In progress:**

- **topic-football-legends** (+ `topic-ahly-zamalek` folded in):
  - football-legends is fully written, checked and through the content-rules reading.
  - ahly-zamalek has 30 of 32 writer briefs done (`t1-3-h` and `t1-6-h` left). Its checks and
    readings are not started.
  - Next:
    1. Finish the two writers.
    2. `prepare-check topic-ahly-zamalek` and run the checkers.
    3. `prepare-policy` and `prepare-level` for ahly-zamalek.
    4. `prepare-repeats topic-football-legends topic-ahly-zamalek` and run the readers.
    5. `assemble topic-football-legends`.
- **topic-olympics-sports:** 10 of 24 phase-1 writer briefs are done. The 14 left are listed by
  `status.js --todo`.

**Not started:** every other live topic. Each has its phase-1 writer briefs written (about 24
each), and 1,582 briefs in all are still to write.

**Not live:** `topic-egyptian-cinema` (with theatre-comedy and egyptian-series) and `topic-wwe`
ship once they reach 300. `topic-greek-mythology` stays out under the content rules.

**Picture track:** done only for world-landmarks. Still to do for the other 23 picture topics:
`image-briefs` → `fetch-candidates` → `prepare-image-check` → the text checks.

**Second round:** after the first pass of a topic, `topup --per-level 500 <slug>` writes briefs
for its shortfall. World Cup and European football need one, as the table shows.

## Running one brief

Every brief is a self-contained Markdown file. Give an agent this prompt:

> Follow the brief at `<absolute path to the .md>`. Read it and do exactly what it says. When
> done, reply with only the number it asks you to reply with.

The agent writes its output file at the path the brief names. A writer may look facts up on
the web. Up to about 20 agents ran at once.

An output counts as done when its file exists and parses as JSON. A writer cut off mid-job
usually wrote nothing, so run it again.

## Per-topic pipeline

```bash
nvm use 20.20.2
b() { npx ts-node -P tsconfig.seed.json tools/content/build-bank.ts "$@" 2>&1 | grep -v "npm notice"; }
```

1. **Writers:** all `jobs/w/<slug>/*.md` with no `raw/<slug>/<name>.json`. Take the briefs of a
   topic and every topic folded into it (`into` in `topics.json`).
2. **Checks:** `b prepare-check <slug>`, then run each printed `jobs/c/<slug>/<n>.md`. For the
   three strict topics, `b prepare-strict <slug>` follows.
3. **Readings:** `b prepare-policy <slug>`, then the readers. `b prepare-level <slug>`, then the
   readers (often none).
4. **Repeats**, once the whole fold group is written and checked:
   `b prepare-repeats <parent> <each folded slug>`, then the `jobs/r/<n>.md` it prints.
   **Always pass the slugs.** With none, it takes every topic, including those whose writers are
   still running.
5. **Assemble into a scratch folder, never straight into the catalogue:**
   `b assemble --per-level 500 --out /tmp/asm <parent>`. It prints the counts. It also writes
   `/tmp/asm.policy-kept.json` and `.data/bank/report.json`.
6. **Compare with what ships.** Every id in `content/catalog/<parent>/quiz.json` must still be
   in `/tmp/asm/<parent>/quiz.json`, unless `topics.json` `exclude` names it. A missing id with
   no exclude is a bug: stop.
7. Copy `/tmp/asm/<parent>/quiz.json` (and `media.json`) into `content/catalog/<parent>/`.
8. Take only the new entries of `/tmp/asm.policy-kept.json`, as a patch:
   `diff -u content/bank/policy-kept.json /tmp/asm.policy-kept.json | patch -p0 content/bank/policy-kept.json`.
   Read the diff first. It must only add lines.
9. For a picture topic, run `npm run content:media -- build <parent>`, which renders the sizes
   into `.data/catalog-media`. Wikimedia sometimes answers 429: retry later.
10. Checks: `npm run content:policy` must report 0 certain hits and 0 open, and
    `npx jest src/catalog` must pass.
11. Back up: `b backup --label phase1-<topic>`.

Fold groups (`into`):
- egypt-national-team → world-cup
- champions-league, premier-league, spanish-football → european-football
- ahly-zamalek → football-legends
- theatre-comedy, egyptian-series → egyptian-cinema
- tarab, arabic-songs → world-music
- old-cartoons → disney-pixar
- proverbs → arabic-literature
- arab-food → world-food
- naruto, one-piece → naruto-one-piece

## Before committing and pushing

- **A push to `main` deploys to production** (`deploy-backend.yml` runs after CI is green). A
  commit that adds picture questions needs Mahmoud to run `npm run content:media -- upload`
  first. Without it, those pictures show broken.
- Commit only when Mahmoud asks. Put no AI attribution anywhere (`CLAUDE.md`).
- Run the checks in `CLAUDE.md`. Any change to `contracts/` needs a `VERSION` bump.
