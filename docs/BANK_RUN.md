# Question banks: phases 1 and 2, where they stand and how to go on

State on 2026-12-16. The bank rules themselves are in `content/README.md` ("Question banks") and
the tool's header (`tools/content/build-bank.ts`). This file is the runbook for whoever continues
the approved phases.

## The goal and the owner's decisions

- Every topic reaches **500 easy, 500 medium and 500 hard** questions in phase 1. The count
  includes what already ships. Phase *k* brings each level to *k* × 500, up to phase 10.
- **Each phase runs only after Mahmoud approves it.** Phases 1 and 2 are approved; phase 2 was
  approved on 2026-12-08, with a target of **1000 easy / 1000 medium / 1000 hard**. Phase 1 is
  still incomplete. Before phase 3, a bank's questions must move out of its single document,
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
- The app is for entertainment: include amusing true facts, surprising details and playful
  Egyptian-readable questions where the topic suits them (roughly one in five when certain
  material supports it). Keep believable options and the assigned difficulty. No invented
  anecdotes or forced jokes; religious topics remain respectful. This applies to unfinished
  and future writer briefs from 2026-12-14, without rewriting completed outputs.
  Humour belongs in the true fact; all three wrong choices must stay believable. Blind
  checkers explicitly reject absurd options, mismatched categories and giveaway wording.
- **Stop execution at 95% of the weekly usage limit** (updated by Mahmoud on 2026-12-08):
  start no new writer, checker or reader, stop active bank jobs, save a checkpoint and report.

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

## Status on 2026-12-16

Mahmoud reaffirmed the immediate target on 2026-12-13: finish phase 1 as fast as the
existing checks allow. Of 63 live banks, only general knowledge and world landmarks meet
500 in every level. The current live-bank deficit is 33,413 accepted questions. The admin catalogue
also lists 61 fixed hand-made quizzes (975 items); those are outside this growth run.
Three fresh worker contexts run in parallel. Arabic language's first pass and verified backup
are complete; English's first pass and verified backup are complete. World food and Arab
food have passed local gates and their verified backup. The brands first pass and verified
backup are complete; the cars and money first passes and verified backups are complete.
Strange facts and riddles and math have passed local gates and their verified backups.
Ramadan and feasts and the Quran have passed local gates and their verified backups.
Seerah is running next in `p1-queue.txt` order.
Do not add more phase-2 volume before phase 1 is
covered. The per-topic checks and 95% weekly cutoff remain mandatory. The detailed gaps
are saved in `.data/bank/run/p1-gaps-20261213.json` (and `.csv`).
Including the one applicable bank not yet live, the deficit is 34,913; its row is in
`p1-all-topic-gaps-20261213.json`. Current totals: 62,565 bank questions, 63,540 catalogue items.
These are file counts. Production readback for `ee5c8dd` has one admin removal in Asia
(442 easy versus 443 in its file); preserve it and allow one extra easy question there.

**In the catalogue (this commit):**

| Topic | Questions (E/M/H) | Short of 500 |
|---|---|---|
| topic-general-knowledge | 2978 (990/992/996) | phase 1 done; phase-2 refills deferred |
| topic-world-landmarks | 1500 (500/500/500), 188 pictures | done; existing pictures unchanged in this batch |
| topic-world-cup (+ egypt-national-team) | 1197 (403/352/442) | E+97, M+148, H+58 |
| topic-european-football (+ champions-league, premier-league, spanish-football) | 1385 (493/404/488) | E+7, M+96, H+12 |
| topic-football-legends (+ ahly-zamalek) | 1140 (437/376/327) | E+63, M+124, H+173 |
| topic-olympics-sports | 1326 (456/489/381) | E+44, M+11, H+119 |
| topic-egypt | 1265 (443/418/404) | E+57, M+82, H+96 |
| topic-arab-world | 1299 (448/426/425) | E+52, M+74, H+75 |
| topic-world-capitals | 1136 (242/441/453) | E+258, M+59, H+47 |
| topic-africa | 1335 (419/416/500) | E+81, M+84 |
| topic-asia | 1355 (443/412/500) | E+57, M+88 |
| topic-europe | 1280 (391/405/484) | E+109, M+95, H+16 |
| topic-americas-oceania | 1363 (461/402/500) | E+39, M+98 |
| topic-rivers-mountains-seas | 1303 (425/405/473) | E+75, M+95, H+27 |
| topic-ancient-egypt | 1280 (361/460/459) | E+139, M+40, H+41 |
| topic-modern-egypt | 1189 (397/405/387) | E+103, M+95, H+113 |
| topic-islamic-history | 1346 (405/441/500) | E+95, M+59 |
| topic-world-wars | 1456 (488/468/500) | E+12, M+32 |
| topic-ancient-civilizations | 1317 (475/465/377) | E+25, M+35, H+123 |
| topic-history-makers | 1063 (325/355/383) | E+175, M+145, H+117 |
| topic-inventions | 1099 (375/368/356) | E+125, M+132, H+144 |
| topic-space | 1160 (376/363/421) | E+124, M+137, H+79 |
| topic-human-body | 1122 (369/363/390) | E+131, M+137, H+110 |
| topic-animals | 602 (183/192/227) | E+317, M+308, H+273 |
| topic-nature | 816 (216/307/293) | E+284, M+193, H+207 |
| topic-physics-chemistry | 912 (279/323/310) | E+221, M+177, H+190 |
| topic-technology | 900 (242/312/346) | E+258, M+188, H+154 |
| topic-health | 746 (209/281/256) | E+291, M+219, H+244 |
| topic-egyptian-cinema (+ theatre-comedy, egyptian-series) | 777 (287/256/234) | E+213, M+244, H+266 |
| topic-hollywood | 1263 (380/383/500) | E+120, M+117 |
| topic-disney-pixar (+ old-cartoons) | 1208 (344/379/485) | E+156, M+121, H+15 |
| topic-marvel-dc | 1174 (294/393/487) | E+206, M+107, H+13 |
| topic-film-series | 1443 (500/443/500) | M+57 |
| topic-world-series | 1384 (474/430/480) | E+26, M+70, H+20 |
| topic-world-music (+ tarab, arabic-songs) | 1037 (332/327/378) | E+168, M+173, H+122 |
| topic-anime | 1130 (317/366/447) | E+183, M+134, H+53 |
| topic-video-games | 1241 (355/386/500) | E+145, M+114 |
| topic-arabic-literature (+ proverbs) | 915 (222/318/375) | E+278, M+182, H+125 |
| topic-world-literature | 1047 (276/271/500) | E+224, M+229 |
| topic-arabic-language | 956 (276/349/331) | E+224, M+151, H+169 |
| topic-english | 1332 (433/419/480) | E+67, M+81, H+20 |
| topic-world-food (+ arab-food) | 1058 (277/316/465) | E+223, M+184, H+35 |
| topic-brands | 1071 (236/335/500) | E+264, M+165 |
| topic-cars | 1046 (290/273/483) | E+210, M+227, H+17 |
| topic-money | 876 (205/236/435) | E+295, M+264, H+65 |
| topic-strange-facts | 864 (209/220/435) | E+291, M+280, H+65 |
| topic-riddles-math | 1246 (362/444/440) | E+138, M+56, H+60 |
| topic-ramadan-feasts | 667 (173/222/272) | E+327, M+278, H+228 |
| topic-quran | 924 (206/323/395) | E+294, M+177, H+105 |

**In progress:**

- **Duplicate-ID repair completed on 2026-12-13.** The assembler now treats shipped
  ownership as bank-specific and stops before writing if an unexcluded shipped ID is lost.
  Fifteen duplicate memberships have explicit bank-scoped exclusions; the earliest shipped
  copy remains in each canonical bank. All 66 existing global exclusions are unchanged.
  At that repair checkpoint the 62 banks contained **38,157 globally unique question IDs** (39,132 catalogue items
  including hand-made quizzes). All earlier unique IDs survive somewhere in their canonical
  bank; no hand-made quiz or Quran text changed. Local seed verification preserves all old
  published records, identities and curator status; reseeding changes nothing.
  General knowledge and world landmarks refill 3 and 1 removed copies from checked text
  reserves. Their completed per-level targets remain met. No picture IDs or media manifests
  changed in this release, so there is no new media to upload. Full evidence and the explicit
  keeper/removal plan are in `.data/bank/run/duplicate-repair-20261213/`.
- **Rivers/mountains/seas:** first pass now assembled: 1,303 (425/405/473), adding 981
  questions from 1,326 drafts. Repeats dropped 331, checks 9, format checks 5; no new policy
  drops or exclusions. All 322 previous IDs remain; 19 old questions receive only approved
  difficulty calibration. Six policy approvals were added by an additive patch.
- The historical first-pass figures below predate duplicate cleanup. The table above gives
  the current counts; topic-scoped exclusions in the manifest explain the removals.
- **Football legends and Olympics/sports:** first passes assembled, checked and backed up.
  Both still need phase-1 top-ups as shown above. Every shipped ID was preserved except the
  three existing football exclusions in `topics.json`; no new exclusions were added.
- **Egypt:** first pass assembled and checked, with 931 new questions from 1321 drafts.
  All 335 nonexcluded existing IDs remain; the two existing exclusions correct the Salah
  Jahin and Sayed Darwish birthplace questions. Seventeen existing questions receive only
  the approved difficulty calibration. Top-ups and the picture track remain.
- **Arab world:** first pass assembled and checked, with 943 new questions from 1284
  drafts. All 356 existing IDs remain; no exclusions were added. Nineteen existing questions
  receive only the approved difficulty calibration. Top-ups and pictures remain.
- **World capitals:** first pass assembled, with 757 new questions from 1073 drafts.
  All 382 existing IDs remain; no exclusions were added. Checks dropped 105, repeats 200
  and format checks 11. Thirty-three existing questions receive only the approved level
  calibration. Future writer scopes now cover city geography, historical capital changes,
  transport and cultural landmarks, keeping all eight subtopic keys and their order.
  Top-ups and pictures remain.
- **Africa:** first pass assembled, with 996 new questions from 1313 drafts.
  All 341 existing IDs remain; no exclusions were added. Checks dropped 35, repeats 250
  and format checks seven; 25 checked questions remain in reserve. Twenty-three existing
  questions receive only the approved difficulty calibration. Easy/medium top-ups and
  pictures remain.
- **Asia:** first pass assembled, with 946 new questions from 1225 drafts.
  All 409 existing IDs remain; no exclusions were added. Checks dropped 24, repeats 250
  and format checks five. Thirty existing questions receive only the approved difficulty
  calibration. Easy/medium top-ups and pictures remain.
- **Europe:** first pass assembled, with 929 new questions from 1295 drafts.
  All 354 existing IDs remain; no exclusions were added. Checks dropped 62, repeats 302
  and format checks two. Nineteen existing questions receive only the approved difficulty
  calibration. Top-ups and pictures remain.
- **Americas/Oceania:** first pass after cleanup: 1,363 (461/402/500), adding 963
  questions from 1,237 drafts. Final provenance: checks dropped 25, repeats 225, format
  checks 5; 19 checked reserves remain. All 400 earlier IDs remain; its one duplicate copy
  is explicitly excluded in favor of the USA bank. Twenty-two earlier questions receive
  only approved difficulty calibration. Easy/medium top-ups and pictures remain.
- **Ancient Egypt:** first pass complete: 1,280 (361/460/459), +942 from 1,241 drafts.
  Drops: 197 repeats, 72 checking failures, 29 policy failures and one unusable draft; no
  reserves. All 338 original IDs remain, with only 11 approved level calibrations. A guard
  caught an older museum-location question displaced by a later landmarks question asking
  the fact in reverse. The later copy has an explicit bank-scoped exclusion; a checked HARD
  text reserve keeps landmarks at 500 per level with the same 188 pictures. Repeat rules
  are unchanged. The policy patch adds 67 approvals and preserves all older entries. Local
  seed/history/idempotence checks pass for both banks.
- **Modern Egypt:** first pass complete: 1,189 (397/405/387), +811 from 1,274 drafts.
  Drops: 313 repeats, 144 checking failures, three policy failures and three unusable drafts;
  no reserves. All 378 earlier IDs remain; 23 receive only approved level calibration.
  No new policy approvals, pictures or modern-Egypt exclusions. Content checks pass with
  zero certain hits/open signs and 212 catalogue tests. The three-bank seed batch preserves
  all 62 quiz identities and complete previous published records; only these three banks
  advance, and a second seed changes nothing. Top-ups remain.
- **Legacy repeat cleanup:** independent reviews confirmed 29 old repeats and kept ten
  distinct pairs. Explicit exclusions remove seven later landmarks copies and 22 general
  knowledge copies, retaining their earlier questions elsewhere. Seven checked text reserves
  keep landmarks at 500 per level with the same 188 pictures. General knowledge stays above
  the phase-1 target; its phase-2 refill gaps are 10/8/4 and wait until phase 1 is covered.
  Fifteen unreleased duplicate or flawed reserve questions are explicitly excluded too.
  No repeat-matching thresholds or existing policy approvals changed.
- **Islamic history:** first pass complete: 1,346 (405/441/500), +978 from 1,333 drafts.
  Checks dropped 42 and repeats 310; no format or policy drops, with three checked reserves.
  All 368 earlier IDs remain, with 18 approved level calibrations and no new exclusions.
  Seven new policy approvals cover places, battle names, personal names and architectural
  ceilings. The first policy output missed a required reason and was rejected; only the fresh
  validated replacement is used. Policy scan has zero certain/open hits; 212 catalogue tests
  pass. Isolated seed advances only this bank, preserves its previous published questions
  and all bank identities, and changes nothing on a second run. Easy/medium top-ups remain.
- **World wars:** first pass complete: 1,456 (488/468/500), +1,051 from 1,334 drafts.
  Drops: 191 repeats, 20 checking failures and three unusable drafts; no policy drops.
  There are 69 checked reserves. All 405 earlier IDs remain, with 24 approved level
  calibrations and no exclusions. Two additive policy approvals cover a church's location
  and a ship's name. Policy scan has zero certain/open hits; 212 catalogue tests pass.
  Isolated seed advances only this bank, preserves all earlier published questions and
  identities, and changes nothing on a second run. Easy/medium top-ups remain.
- **Ancient civilizations:** first pass complete: 1,317 (475/465/377), +956 from 1,409 drafts.
  Drops: 15 unusable, 183 repeats, 246 checking failures and nine policy failures; no reserves.
  All 361 earlier IDs remain, with 14 approved level calibrations and no exclusions or pictures.
  Five additive policy approvals cover historical sites. All 14 fresh blind-order audits pass;
  an attempt that rewrote blind answers after reading the key was rejected and replaced in a
  fresh context. Policy scan has zero certain/open hits; 212 catalogue tests pass. Isolated seed
  preserves all prior published questions and bank identities, with an unchanged second run.
  Top-ups of 25 easy, 35 medium and 123 hard remain.
- **History makers:** first pass complete: 1,063 (325/355/383), adding 673 new questions
  from 1,248 drafts and removing eight old IDs with explicit reasons. New drafts lost 32
  unusable rows, 241 repeats, 292 checking failures and ten policy failures (three explicit
  exclusions plus seven reader failures); no reserves remain. Seven old questions concern
  prohibited religious art, mythology or other religious subjects; one repeats Marie Curie's
  burial location. The earlier copy remains, confirmed by independent reader 592 and Git
  introduction order. All 390 other old IDs remain, with 24 level calibrations and one
  explanation-only policy removal under a reviewed plan. Every question now needs a policy
  reading (`policy: true`); 14 additional independent readings caught unflagged subjects.
  Eight policy approvals were added without changing old lines. The validator permits unused
  approvals only for absent, explicitly excluded IDs with reasons; it rejects their return.
  Media build has zero failures, policy scan zero certain/open hits and 215 catalogue tests
  pass. Isolated seed preserves all earlier versions and identities; a second seed is stable.
- **Inventions:** first pass complete: 1,099 (375/368/356), +690 from 1,242 drafts.
  Drops: 15 unusable, 128 repeats and 409 checking failures; no policy failures or reserves.
  All 409 earlier IDs remain, with 14 approved level calibrations and no exclusions or other
  edits. One additive policy approval covers a surname. Media build has zero failures,
  policy scan zero certain/open hits and 215 catalogue tests pass. Isolated seed preserves
  prior published questions and all bank identities; a second seed is unchanged.
- **Space:** first pass complete: 1,160 (376/363/421), +754 from 1,258 drafts.
  Drops: 22 unusable, 187 repeats, 288 checking failures and seven policy failures; no reserves
  or exclusions. All 406 earlier IDs remain, with 12 approved level calibrations and no other
  edits. Three additive policy approvals cover astronomical names. Media build has zero
  failures, policy scan zero certain/open hits and 215 catalogue tests pass. Isolated seed
  preserves prior published questions and all bank identities; a second seed is unchanged.
- **Human body:** first pass complete: 1,122 (369/363/390), +726 from 1,219 drafts.
  Drops: 12 unusable, 233 repeats, 246 checking failures and two policy failures; no reserves
  or exclusions. All 396 earlier IDs remain, with 11 approved level calibrations and no other
  edits. One additive policy approval covers a wrist-flexion word. Media build has zero
  failures, policy scan zero certain/open hits and 215 catalogue tests pass. Isolated seed
  preserves prior published questions and all bank identities; a second seed is unchanged.
- **Animals:** first pass complete: 602 (183/192/227), +268 from 1,217 drafts.
  Drops: eight unusable, 114 repeats, 827 checking failures and no policy failures; no reserves
  or exclusions. An extra fresh blind review rejected giveaway distractors after the initial
  scratch pass; all drafts and earlier verdicts remain unchanged. Future text and picture
  checkers now explicitly enforce believable wrong options. All 334 earlier IDs remain,
  with ten approved level calibrations and no other edits. One additive policy approval
  covers an animal name. Media build has zero failures, policy scan zero certain/open hits
  and 215 catalogue tests pass. Isolated seed preserves prior published questions and all
  bank identities; a second seed is unchanged.
- **Nature:** first pass complete: 816 (216/307/293), +415 from 1,255 drafts.
  Drops: 33 unusable, 198 repeats, 609 checking failures and no policy failures; no reserves
  or exclusions. All 401 earlier IDs remain, with 27 approved level calibrations and no
  other edits. Two additive policy approvals cover a facility name and a church as a place.
  Media build has zero failures, policy scan zero certain/open hits and 215 catalogue tests
  pass. Isolated seed preserves prior published questions and all bank identities; a second
  seed is unchanged.
- **Physics and chemistry:** first pass complete: 912 (279/323/310), +495 from 1,227 drafts.
  Drops: 19 unusable, 159 repeats, 554 checking failures and no question-level policy failures;
  no reserves or exclusions. One new mythology-origin explanation is omitted; the elemental
  atomic-number question remains. All 417 earlier IDs remain, with 37 approved level
  calibrations and no other edits. There are no new policy approvals. Media build has zero
  failures, policy scan zero certain/open hits and 215 catalogue tests pass. Isolated seed
  preserves prior published questions and all bank identities; a second seed is unchanged.
- **Technology:** first pass complete: 900 (242/312/346), +489 from 1,335 drafts.
  Drops: 23 unusable, 113 repeats, 710 checking failures and no policy failures; no reserves
  or exclusions. All 411 earlier IDs remain, with 11 approved level calibrations and no other
  edits. One additive policy approval covers a camera brand. This topic is not marked for
  pictures. Policy scan has zero certain/open hits and 215 catalogue tests pass. Isolated
  seed preserves prior published questions and all bank identities; a second seed is unchanged.
- **Health:** first pass complete: 746 (209/281/256), +366 from 1,399 drafts.
  Drops: 28 unusable, 127 repeats and 878 checking failures; no policy failures,
  reserves or exclusions. All 380 earlier IDs remain, with 30 approved level
  calibrations and no other edits. No new policy approvals or pictures. Policy scan
  has zero certain/open hits and 215 catalogue tests pass. Isolated seed preserves
  prior published questions and all 62 bank identities; a second seed is unchanged.
- **Egyptian cinema, theatre/comedy and Egyptian series:** first pass creates one new bank
  of 777 (287/256/234). The 72 fresh writer briefs produced 1,821 drafts; 725 enter this bank
  and 52 previously checked reserves complete it. Fresh drafts lose 38 unusable rows,
  186 repeats, 819 checking failures and 53 explicitly excluded candidates; no reserves remain.
  The manifest records 64 exclusions across fresh and earlier candidates: 46 repeat copies,
  15 factual, wording or giveaway failures, and three prohibited religious subjects.
  Five unsupported or incorrect explanations are omitted while their valid questions remain.
  All three source topics now require complete policy readings. Independent whole-bank
  readings include the actual choices and 56 read-only neighbouring fixed-quiz references;
  audited input ranges and explicit finding decisions bind the final 777-question subset.
  Six policy approvals are added without changing older records. No pictures or fixed quizzes
  change. Policy scan has zero certain/open hits and 216 catalogue tests pass.
  Isolated seed proves the bank was absent, creates it once, preserves all 62 existing
  bank identities and previous versions, and changes nothing on a second seed.
- **Hollywood:** first pass reaches 1,263 (380/383/500), adding 855 new questions
  from 1,406 drafts and removing three published policy failures through explicit exclusions.
  Fresh drafts lose five unusable rows, 119 repeats, 343 checking failures and four policy
  failures; 80 checked reserves remain. All 408 nonexcluded published IDs remain, with
  32 approved level calibrations and no other edits. A full policy reading found biblical
  relic/scripture and Greek-myth artwork subjects that word matching had missed.
  An independent specialist confirmed those exclusions and cleared a false rejection of
  Palestinian city names, preserving that published question. Nine policy approvals are added
  without changing old records. No new pictures or fixed quizzes change.
  Policy scan has zero certain/open hits and 216 catalogue tests pass. Isolated seed
  preserves all previous published versions and all 63 bank identities; reseeding is unchanged.
- **Disney/cartoon classics:** first pass reaches 1,208 (344/379/485), adding 723 questions
  and explicitly excluding 15 old policy failures, for a net gain of 708. The 48 fresh writer
  briefs produce 1,254 drafts: 695 enter the bank, 28 earlier checked reserves complete it,
  and 20 unusable rows, 70 repeats, 450 checking failures and 19 policy failures are dropped.
  All 485 nonexcluded published IDs remain, with 28 approved level calibrations and no
  other edits. Both source topics now require whole policy readings. Thirteen fresh blind
  audits pass. Specialist readings clear ordinary fictional names and preserve four old
  false positives; a bounded subject reading consistently applies the myth/feast artwork
  rule to production credits as well as plot questions. The 15 exclusions cover Greek and
  Polynesian mythology, Day of the Dead works and a deity in a wrong option, with sources.
  Four policy approvals are added without changing old records. One new question remains
  without its prohibited religious-musical explanation. No new pictures or fixed quizzes change.
  Policy scan has zero certain/open hits and 223 catalogue tests pass on current `ff81ab7`
  (216 before that upstream update). Isolated seed preserves all previous published versions
  and 63 bank identities; a second seed is unchanged.
- **Marvel/DC:** first pass reaches 1,174 (294/393/487), adding 853 questions and explicitly
  excluding 11 older deity/mythology questions, for a net gain of 842. The 24 fresh writer
  briefs produce 1,461 drafts: 852 enter the bank, one earlier checked reserve completes it,
  and 39 unusable rows, 103 repeats and 467 checking failures are dropped. All 321 other
  published IDs remain, with 12 approved level calibrations. One older explanation is
  omitted under a reviewed plan; its neutral film release-year question stays unchanged.
  Fourteen fresh blind audits pass. Specialist policy reading clears ordinary fictional
  names, objects, places and neutral film metadata; explicit exclusions address literal
  mythology subjects and deity options, with sources. Three policy approvals are added
  without changing old records. No pictures or fixed quizzes change. Policy scan has zero
  certain/open hits and all 223 catalogue tests pass. Isolated seed preserves previous
  published versions and all 63 bank identities; a second seed changes nothing.
- **Film series:** first pass reaches 1,443 (500/443/500), adding 1,021 questions and
  explicitly excluding five older relic/clergy subjects, for a net gain of 1,016. From 1,400
  fresh drafts, checks drop 198, repeats 143, unusable format two and policy filters five;
  31 checked reserves remain. Two policy drops are automatic name matches; filter rules
  are unchanged. All 422 other published IDs remain, with 22 level calibrations and no
  other edits. Twenty full policy readings, a specialist reading and a bounded clergy
  reading resolve false name/place/birthday flags and apply the clergy-option rule
  consistently to older questions. Two new questions stay without their explanations.
  Twenty-one policy approvals are added; every older record stays unchanged, including
  the old ghost-name approval whose question is now explicitly excluded. All 24 final
  writer traces and 14 blind-order audits pass. No pictures or fixed quizzes change.
  Policy scan has zero certain/open hits, all 223 catalogue tests pass, and isolated seed
  preserves all previous published versions and 63 bank identities; reseeding changes
  nothing. A top-up of 57 medium questions remains.
- **World series:** first pass reaches 1,384 (474/430/480), adding 1,014 questions and
  explicitly excluding five older faith/mythology/clergy subjects, for a net gain of 1,009.
  From 1,412 fresh drafts, checks drop 282, repeats 106, unusable format six and policy
  filters four (one automatic name hit); no reserves remain. All 370 other published IDs
  stay, with 13 level calibrations and no other edits or explanation omissions. Nineteen
  full policy readings and one bounded specialist reading distinguish ordinary human,
  monster-alias and animal names from actual faith subjects, including a priestess option.
  Sixteen policy approvals are added without changing older records. All 24 final writer
  traces and 14 blind-order audits pass; the first failed blind attempt is archived and
  replaced in a fresh context. No pictures or fixed quizzes change. Policy scan has zero
  certain/open hits, all 223 catalogue tests pass, and isolated seed preserves every
  previous published version and all 63 bank identities; reseeding changes nothing.
  Top-ups of 26 easy, 70 medium and 20 hard remain.
- **World music (+ tarab, arabic songs):** first pass reaches 1,037 (332/327/378),
  adding 541 questions and explicitly excluding four older church-music/clergy subjects,
  for a net gain of 537. From 1,037 fresh drafts, checks drop 364, repeats 130 and unusable
  format 21; 522 are selected, alongside 19 previously checked reserves. No new policy
  drops or reserves remain. All 496 other published IDs stay, with 36 level calibrations
  and no other edits or explanation omissions. A folded source replaced one old item's
  wrong-answer set; its exact published options are restored in scratch and verified.
  Fifteen full policy readings and three bounded readings keep figurative film titles and
  geographical mentions while rejecting gospel, priesthood, a church-cantor role and a
  Mass option. Four policy approvals are added; all older records stay unchanged,
  including approvals for the explicitly excluded IDs. All 55 final writer traces and
  11 blind-order audits pass. No pictures or fixed quizzes change. Policy scan has zero
  certain/open hits, all 223 catalogue tests pass, and isolated seed preserves all previous
  published versions and 63 bank identities; reseeding changes nothing. Top-ups of
  168 easy, 173 medium and 122 hard remain.
- **Anime:** first pass reaches 1,130 (317/366/447), adding 775 questions and explicitly
  excluding 32 older deity, mythology and religious-art subjects, for a net gain of 743.
  From 1,399 fresh drafts, checks drop 465, repeats 85, unusable format 21 and policy
  filters 53 (49 reader decisions and four automatic name matches). No reserves remain.
  All 355 other published IDs stay, with 13 level calibrations, one reviewed explanation
  omission and no other changes. Three new explanations are omitted, including one that
  confused Shinigami with Shikigami. Sixteen full policy readings and two independent
  readings of 127 flagged/related MCQs distinguish ordinary techniques, human names,
  fictional comets and fighter roles from actual deity roles and deity-centered works.
  Official work profiles, publisher descriptions and archived production notes support
  the specific exclusions. Three policy approvals are added without changing any older
  record. All 24 final writer traces and 15 fresh blind-order audits pass; one failed
  blind attempt is archived and replaced fresh. Nine scoped repeat readings and one
  follow-up reading are complete. No pictures or fixed quizzes change. Policy scan has
  zero certain/open hits, all 223 catalogue tests pass, and isolated seed preserves all
  previous published versions and 63 bank identities; reseeding changes nothing.
  Top-ups of 183 easy, 134 medium and 53 hard remain.
- **The phase-1 queue continues with** `topic-video-games`, then the remaining fold groups
  and their missing writer briefs in `p1-queue.txt`. Writer round numbers are separate from phase numbers.
  No further writer group starts until the preceding group passes its topic gates and backup.

**Not started:** every other live topic. Each has its phase-1 writer briefs prepared (about 24
each); `status.js --todo` gives the current remaining queue.

**Not live:** `topic-wwe` ships once it reaches 300. `topic-greek-mythology` stays out under the content rules.

**Picture track:** done only for world-landmarks. Still to do for the other 23 picture topics:
`image-briefs` → `fetch-candidates` → `prepare-image-check` → the text checks.

**Second round:** after the first pass of a topic, `topup --per-level 500 <slug>` writes briefs
for its shortfall. Start with World Cup and European football, then the other short banks in
the table and the remaining queue.

## Starting phase 2

General knowledge completed phase 2 on 2026-12-09: 3000 questions (1000 per level), with all
1500 previously shipped IDs retained and no new exclusions. Two writer rounds produced 2271
questions: 533 fell as repeats, 195 at the checks, 4 under the content rules and 11 as unusable;
1443 entered the catalogue, 85 remain as checked reserves, and 57 older reserves filled the
remaining places. The policy patch added nine entries. Policy scan: 0 certain hits / 0 open;
all 164 catalogue tests passed. Local seed checks cover all 62 topic banks, preserve the prior
published version and confirm that a second seed changes no quiz identity, version or item.
The 2026-12-13 legacy cleanup subsequently removed 22 confirmed repeat copies, leaving
990/992/996. Restore its phase-2 shortfall only after the remaining phase-1 coverage.

Phase 2 started with `topic-general-knowledge` after it reached 500/500/500, targeting
1000 per level including shipped questions. Keep the unfinished phase-1 queue and
outputs intact; phase-2 approval does not mean phase 1 is complete.

`topup --per-level 1000 topic-general-knowledge` prepares the next writer round. Record only
the newly generated briefs in `.data/bank/run/p2-queue.txt`; run every brief in a fresh context,
with writers and blind checkers separate. Follow the same per-topic pipeline, using
`assemble --per-level 1000 --out <scratch>` and a `phase2-<topic>` backup label. The tool caps
one writer round at 60 questions per subtopic and level, so further rounds may be needed.

Review the `full` proposal before expanding thin topics. Football's first pass added 734 catalog
items from 1484 phase-1 questions written (about 49.5%); it has not been marked `full`.
The picture target remains about 10% per level for picture topics. Uploads remain Mahmoud's
step before a commit adding pictures. Phase 3 and the storage migration remain unapproved.

## Running one brief

Every brief is a self-contained Markdown file. Give an agent this prompt:

> Follow the brief at `<absolute path to the .md>`. Read it and do exactly what it says. When
> done, reply with only the number it asks you to reply with.

The agent writes its output file at the path the brief names. A writer may look facts up on
the web. Up to about 20 agents ran at once.

An output counts as done when its file exists and parses as JSON. A writer cut off mid-job
usually wrote nothing, so run it again.

A preflight found 40 old published-question pairs matched by the text heuristic. Two independent
reviews confirmed 29 repeats, retained ten distinct pairs and deferred one overbroad religious-history
claim to the complete Seerah pipeline. The source now protects already shipped IDs against
heuristic similarity; it leaves `sameAsk`/`mirrored` and all fresh-candidate rules unchanged.
Regressions cover existing distinct events, new repeats, explicit exclusions, folded
ownership, ID collisions and deferring new pictures without losing shipped ones.
Before finalizing later topics, review `.data/bank/run/published-pair-canonical-plan-20261213.json`:
the 29 approved removals are applied; four proposals rejected by the second reader must stay.
Keep any earliest-copy exception and its source reason in the manifest. Only the ambiguous
Seerah firstborn claim remains pending; do not prepare its repeats before its whole group is checked.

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
   Read the diff first. It must only add lines. If assembly omits old approvals for excluded
   items, preserve those original records and build the patch from new entries only.
   Stale-approval validation accepts such records only while the explicitly excluded item is absent.
9. For a picture topic, run `npm run content:media -- build <parent>`, which renders the sizes
   into `.data/catalog-media`. Wikimedia sometimes answers 429: retry later.
10. Checks: `npm run content:policy` must report 0 certain hits and 0 open, and
    `npx jest src/catalog` must pass.
11. Back up: `b backup --label phase1-<topic>`.

The restored work folder also includes `python3 .data/bank/run/review-topic.py <parent>`.
After the whole group's writers finish, it runs steps 2–5 with a fresh context per brief,
three model workers, protected writer hashes and the 95% weekly cutoff. Policy and level
preparation run in parallel. After Sol 6.1 capacity stalls on 2026-12-14, unfinished writers
use Luna; independent blind/strict checkers, repeat readers and retries use Sol 6.2.
Policy and level readers use Luna. From the next group after health, hard writers use
Sol 6.2; easy/medium writers stay on Luna. The retained retry samples produced more
usable hard questions, although the samples are small and not a controlled comparison.
The ignored runner switches only `-h` writer jobs via `BANK_HARD_WRITER_MODEL`.
Set `BANK_BRIEF_MODEL=gpt-6-luna`, `BANK_HARD_WRITER_MODEL=gpt-6.2-sol`,
`BANK_REVIEW_MODEL=gpt-6.2-sol` and `BANK_BRIEF_RETRY_MODEL=gpt-6.2-sol` when resuming
`grow-topic.py`. Completed outputs are reused unchanged. The runner can use fewer workers via `BANK_MAX_WORKERS=1..3`
when an independent review occupies a slot. A malformed output is archived and retried once in
a fresh Sol context; a second failure stops the queue. Valid outputs are reused.
Writer rows with repeated answer choices are left for the bank cleaner to reject before
checking; valid rows in the same JSON file are retained. A writer file with only repeated-choice rows,
wrong levels, malformed JSON and checker audit failures still stop or retry as before.
`--no-new-pictures` preserves shipped pictures and fills from checked text while new picture
candidates wait for the image track and upload.
Writer and checker briefs are self-contained: use their own inputs, not memories, old run
logs or other jobs' outputs.
A bank that has never shipped also needs an independent final reading of the whole
scratch bank, including its neighbouring subtopics. The restored operational helpers
prepare `f` briefs, bind the reading to the exact scratch SHA/count, and block new-bank
inspection until every finding is resolved. Its first isolated seed must prove the bank
was absent beforehand and that every existing bank stays unchanged.

It stops at scratch assembly: inspect the existing IDs and read the additive policy diff,
then complete steps 6–11. The per-topic media, policy, catalogue, seed-history and
idempotence checks and backups still run for every topic. For content-only updates, reuse
the full application validation of unchanged code; verify that only `content/` and
`docs/BANK_RUN.md` differ from that validated base. Application or tool-code changes need
the checks in `CLAUDE.md`. CI independently measures from its last successful main commit
and skips its full suite only for eligible content-only changes. Full local and CI validation passed at `12b4579`. The newer app code at `57e008c`
passed its full CI checks, and the isolated seed refresh preserved all bank data;
`aec2313` is now the code-validation base: its complete CI run `49496910054` passed,
including unit, integration and end-to-end tests. Its Apple-credential schema,
client and compiled seed were refreshed in the isolated database; all 63 bank identities,
versions and counts stayed unchanged, and reseeding changed nothing.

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

- **A push to `main` deploys to production** (`deploy-backend.yml` runs on the push; no CI runs before it). A
  commit that adds picture questions needs Mahmoud to run `npm run content:media -- upload`
  first. Without it, those pictures show broken.
- Commit only when Mahmoud asks. Put no AI attribution anywhere (`CLAUDE.md`).
- Run the checks in `CLAUDE.md`. Any change to `contracts/` needs a `VERSION` bump.

The box release runs `node dist/prisma/tasks/verify-catalog.js` after startup. This is
read-only: it compares every current published bank document, count and draw setting with
the effective catalogue inside the image, including `CatalogQuestionEdit` rows and fails the release check on a missing, duplicate or stale
bank. Locally use `npm run db:catalog:verify` against the intended database. Container
startup still runs migrations and the normal seed; the verifier does not seed or modify data.

Question-level admin edits and removals are preserved by the current seed and verifier.
The gap report counts versioned files; also verify effective per-level counts on release.
Do not undo an admin removal just to reach the question target.

Production release `ee5c8dd` is verified: 63 published banks, 62,564 questions, all matching
its effective image catalogue, including the Quran bank's 530 additions with all 394
earlier IDs retained. CI `49891844777` passed and deployment `49891944485` succeeded.
Full application validation passed at `aec2313` (CI `49496910054`), with the isolated
schema/client/build/seed refresh preserving all 63 banks.
The release files contain 62,565 questions. Asia's one existing admin removal is preserved
(442 easy in production versus 443 in its file); no other per-level difference was found.

World literature's first pass is released and verified at 1,047 questions (276 easy / 271
medium / 500 hard). It preserves both isolated test revisions and their previous published
records. Normal growth verification stays strict; the explicit content-revision mode checks
unchanged counts and changed current items.

Arabic language's first pass reaches 956 questions (276 easy / 349 medium / 331 hard), adding
608 from 1,320 drafts. Checks drop 471, repeats drop 76 and 165 are unusable; no policy drops
or reserves remain. All 348 published IDs survive, with 57 hard-to-medium difficulty moves
and no other old edits, exclusions or explanation omissions. All 24 single-write traces,
12 blind checker audits, 13 full policy readings and five scoped repeat readings pass.
No policy additions or pictures are needed. Its 46.06% fresh acceptance is recorded for
capacity review at phase approval; the bank is not silently marked full. The remaining
phase-1 gaps are 224 easy / 151 medium / 169 hard. Policy reports 0 certain hits / 0 open,
all 223 catalogue tests pass, and isolated growth and reseeding preserve all 63 bank
identities and previous published records. Its required archive has 480 critical files
verified byte for byte. The update is released and verified in production as `3908ae2`.
English's first pass reaches 1,332 questions (433 easy / 419 medium / 480 hard), adding 940
from 1,386 drafts. Checks drop 341, repeats drop 88 and 17 are unusable; no policy drops
or reserves remain. All 392 published IDs survive, with 14 difficulty-only moves (four
easy-to-hard and ten hard-to-medium), no exclusions and no explanation omissions. The
24 single-write traces, 14 blind audits, 17 full policy readings, a fresh five-question
context reading and three scoped repeat readings pass. The context reading retains the
Gordian-knot idiom and related history examples without changing their wording. No new
policy approvals or pictures are needed. Policy reports 0 certain hits / 0 open, all 223
catalogue tests pass, and isolated seed history and idempotence preserve all 63 banks.
Its required archive has 519 critical files verified byte for byte. World food and Arab food
follow English in the queue; English's remaining phase-1 gaps are 67 easy / 81 medium
/ 20 hard. English is released and verified in production as `187a290`.

The world-food fold reaches 1,058 questions (277 easy / 316 medium / 465 hard), adding 566
IDs: 504 from 901 fresh drafts and 62 from older checked reserves. Checks drop 329 fresh
drafts, repeats drop 53 and 15 are unusable; no fresh policy drops or reserves remain.
Eight old questions explicitly about non-Islamic festivals are excluded: Chinese and Korean
Lunar New Year, Mid-Autumn, Lantern Festival, Chuseok, Japanese New Year, Easter/Christmas
choices and Sham El Nessim. All 492 other published IDs survive, with 29 difficulty-only
moves (13 easy-to-hard / 16 hard-to-medium). One old Buuz explanation mentioning Mongolian
New Year is omitted; its dish-country question and choices stay. No other old content changes.
All four older cooking-tool approvals remain unchanged. The 47 single-write traces, nine
blind audits, 14 full policy readings, two bounded context readings (20 complete MCQs) and
13 scoped repeat readings pass. No new policy approvals or pictures are needed. Media build
has 0 failures, policy reports 0 certain hits / 0 open and all 223 catalogue tests pass.
Isolated seed history and idempotence preserve all 63 banks. Its required archive has 663
critical files verified byte for byte. Continue the queue with brands. The remaining phase-1
gaps are 223 easy / 184 medium / 35 hard. Food is released and verified in production as
`390daa3`. New picture
candidates remain on the later image track.

Brands reaches 1,071 questions (236 easy / 335 medium / 500 hard), adding 716 from 1,268
fresh drafts. Checks drop 354, repeats drop 99 and 26 are unusable; no fresh policy drops
occur, and 73 checked reserves remain. One old question about the Starbucks siren's anatomy
is explicitly excluded after a fresh 37-question context reading and primary company-history
check. All 355 other published IDs remain, with 21 difficulty-only moves (14 easy-to-hard /
seven hard-to-medium), no other edits and no explanation omissions. The context reading
keeps ordinary company, founder and product questions. All 24 single-write traces, 13 blind
audits, 16 full policy readings and 24 scoped repeat readings pass. Two new approvals for
ordinary Olympus and Deere company references were applied as an additions-only patch;
all older approvals are unchanged. Policy reports 0 certain hits / 0 open and all 223 catalogue
tests pass. Isolated seed history and idempotence preserve all 63 banks. Its required archive
has 635 critical files verified byte for byte. Continue with cars. The remaining phase-1 gaps
are 264 easy / 165 medium. No new images. Brands is released and verified in production as
`f137afb`.

Cars reaches 1,046 questions (290 easy / 273 medium / 483 hard), adding 716 from 1,335 fresh
drafts. Checks drop 498, repeats drop 105 and 16 are unusable; no fresh policy drops or
reserves remain. One old astrological birth-sign question is explicitly excluded after a
fresh 20-question context reading. All 330 other published IDs remain, with eight difficulty-only
moves (two easy-to-hard / six hard-to-medium), no other edits and no explanation omissions.
All 24 single-write traces, 13 blind audits, 14 full policy readings and 29 scoped repeat
readings pass. A second independent reading of 18 complete MCQs keeps the proposed company-name,
driver-name, civic-heraldry and geometric-shape approvals. Its final questions are byte-identical
to the first inspected scratch. Seven new approvals were applied as an additions-only patch;
all older values are unchanged. Policy reports 0 certain hits / 0 open and all 223 catalogue
tests pass. Isolated seed history and idempotence preserve all 63 banks. Its required archive
has 678 critical files verified byte for byte. Continue with money. The remaining phase-1
gaps are 210 easy / 227 medium / 17 hard. No new images. Cars is released and verified in
production as `345d1c9`.

Money reaches 876 questions (205 easy / 236 medium / 435 hard), adding 560 from 1,137 fresh
drafts. Checks drop 428, repeats drop 133, 15 are unusable and one is held by an automatic
wording filter on a personal name. The latter is recorded for a fresh wording repair during
refills; it is not a claim that the historical person is another god. No raw output or key
was edited. All 316 published IDs remain, with 17 difficulty-only moves (four easy-to-hard /
13 hard-to-medium), no exclusions and no explanation omissions. All 24 single-write traces,
11 blind audits, 12 full policy readings and 32 scoped repeat readings pass. No new policy
approvals or pictures are needed; both older approvals remain unchanged. Its 49.25% fresh
acceptance is recorded for capacity review at phase approval, without silently marking the
bank full. Policy reports 0 certain hits / 0 open and all 223 catalogue tests pass. Isolated
seed history and idempotence preserve all 63 banks. Its required archive has 624 critical
files verified byte for byte. Continue with strange facts. Money is released and verified
in production as `9521b34`.
The remaining phase-1 gaps are 295 easy / 264 medium / 65 hard.

Strange facts reaches 864 questions (209 easy / 220 medium / 435 hard), adding 504 from
1,330 fresh drafts. Checks drop 596, repeats drop 216, 12 are unusable and two are filtered
by policy readers. One old question translating kamikaze through its non-Islamic divine-wind
legend is explicitly excluded. All 360 other published IDs remain, with 13 difficulty-only
moves (eight easy-to-hard / five hard-to-medium). The Commodus arena-history question stays
with only its mythological-Hercules explanation omitted. Fresh independent context readings
cover all six canonical legacy approvals and related examples: 23 items for translation and
costume history, then 29 for the explanation and ordinary Roman history. The helmet-image
question remains. No other old content changes. One additive approval covers Buddy Holly
as a singer surname in an Elvis army-service question; every older approval is unchanged.
All 24 single-write traces, 13 blind audits, 13 full policy readings and 22 scoped repeat
readings pass. A Python-heredoc parser correction is bound to the actual failed-before-write
trace and rejection regressions; raw files and original traces are unchanged. Its 37.89%
fresh acceptance is recorded for capacity review, without marking the bank full. Policy
reports 0 certain hits / 0 open, 223 catalogue tests pass, and isolated seed history and
idempotence preserve all 63 banks. No new images. Its required archive has 650 critical files
verified byte for byte. It is released and verified in production as `f22066a`. Remaining
phase-1 gaps: 291 easy / 280 medium / 65 hard.

Riddles and math reaches 1,246 questions (362 easy / 444 medium / 440 hard), adding 870
from 1,299 fresh drafts. Checks drop 277, repeats drop 124, 28 are unusable and no fresh
questions are filtered by policy. One old Sham el-Nessim weekday question is explicitly
excluded. All 376 other published IDs remain, with 23 hard-to-medium difficulty-only moves.
Only the martyr-commemoration explanation of a civil calendar-epoch question is omitted;
no other old content changes. A fresh 58-item context reading keeps the abstract passenger-
count crossing puzzle, ordinary Coptic month and September facts, and the canonical civil
Gregorian-reform approval. Two additive approvals cover birthday age calculations; every
older approval is unchanged. All 24 single-write traces, 13 blind audits, 17 full policy
readings and 18 scoped repeat readings pass. Two invalid writer attempts are archived and
replaced in fresh contexts; valid short arrays are retained. Policy reports 0 certain hits /
0 open, all 223 catalogue tests pass, and isolated seed history and idempotence preserve all
63 banks. No new images. Its required archive has 615 critical files verified byte for byte.
It is released and verified in production as `ad0d19a`. Remaining phase-1 gaps: 138 easy /
56 medium / 60 hard.

Ramadan and feasts reaches 667 questions (173 easy / 222 medium / 272 hard), adding 291
from 783 fresh drafts. Checks drop 378, repeats drop 101, 13 are unusable and no fresh
questions are filtered by policy. All 376 published IDs remain, with 21 difficulty-only
moves (19 hard-to-medium / two easy-to-hard), no exclusions and no old explanation changes.
Fresh 50-item and final 59-item context readings apply the stated Egyptian-side history and
neutral TV-metadata boundaries consistently, including all four canonical approvals and
related examples. The cleared Port Said civic-date question is then dropped as a repeat
of its Modern Egypt counterpart. The new Taba flag-date question keeps its plain answer
with only its bilateral-arbitration explanation omitted. Unpublished Thanksgiving and
Naadam controls remain filtered. One additive approval covers song/album metadata with
plain title choices; every older approval remains unchanged. All 24 single-write traces,
eight blind audits, five new full policy readings and 11 scoped repeat readings pass. Its
37.16% fresh acceptance is recorded for capacity review without marking the bank full.
Policy reports 0 certain hits / 0 open, all 223 catalogue tests pass, and isolated seed
history and idempotence preserve all 63 banks. No new images. Its required archive has 527
critical files verified byte for byte. It is released and verified in production as `83e9111`.
Remaining phase-1 gaps: 327 easy / 278 medium / 228 hard.

The Quran bank reaches 924 questions (206 easy / 323 medium / 395 hard), adding 530 from
939 fresh drafts. Blind checks drop 193, strict-source readings filter 30, repeats drop 169
and 17 are unusable. All 394 published IDs remain, with 33 difficulty-only moves (19
hard-to-medium / 14 easy-to-hard), no exclusions and one optional Al-Kahf quotation
explanation omitted because its word separation differs from the canonical text. Question,
key and choices stay. Fresh 76-item and 27-item context readings keep the God-of-Moses and
false-idol questions under Islam's own-telling exception, keep all ten canonical approvals,
and reject unpublished invented-dialogue controls. Seven additive approvals cover exact
Quran excerpts with plain answers and Islamic references to earlier revealed books; every
older approval is unchanged. All 24 single-write traces, nine blind audits, 11 strict
readings, 13 full policy readings and 14 scoped repeat readings pass. Two invalid writer
attempts are archived and replaced in fresh contexts. The canonical Quran checksum is
unchanged before writing, after writing, after strict review and after all local gates.
Policy reports 0 certain hits / 0 open, all 223 catalogue tests pass, and isolated seed
history and idempotence preserve all 63 banks. No new images. Its required archive has 658
critical files verified byte for byte. It is released and verified in production as `ee5c8dd`.
Remaining phase-1 gaps: 294 easy / 177 medium / 105 hard.

Seerah reaches 866 questions (233 easy / 243 medium / 390 hard), adding 516 IDs: 515 from
984 fresh drafts and one previously checked reserve. Blind checks drop 235, strict-source
readings filter 48, repeats drop 175 and 11 are unusable. One published question is explicitly
excluded because its wrong choices imitate the Prophet’s invitation to Heraclius; all 350
other published IDs remain. There are 22 difficulty-only moves (21 hard-to-medium / one
easy-to-hard), with no old explanation removals or other edits. Fresh 34-item and 19-item
context readings distinguish authentic Quran excerpts, ordinary reward descriptions, familiar
dhikr and building history from invented sacred dialogue. All nine canonical approvals stay
unchanged. Three additive approvals cover plain seal inscriptions, an ordinary historical
person option and names of an Islamic day. All 24 single-write traces, ten blind audits,
12 strict readings, 12 full policy readings and eight scoped repeat readings pass. Two invalid
writer attempts are archived and retried in fresh contexts. The canonical Quran checksum is
unchanged throughout. Policy reports 0 certain hits / 0 open, all 223 catalogue tests pass,
and isolated seed history and idempotence preserve all 63 banks. No new images. Validated
locally; its required archive has 636 critical files verified byte for byte. Production
release follows. Remaining phase-1 gaps: 267 easy / 257 medium / 110 hard.
