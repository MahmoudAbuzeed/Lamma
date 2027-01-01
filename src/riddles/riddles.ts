import { createHash } from 'crypto';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { resolve } from 'path';
import type { QuizDocument } from '../quiz/quiz-document';
import { repoRoot } from '../common/utils/repo-root';

/**
 * «فوازير لمّة»: a season of nightly riddles, the same one for everyone, kept in
 * `content/riddles/<slug>.json`. A night opens at 19:00 in Cairo and is worth
 * full points until the next one opens; a night missed can still be played for
 * half of them, so a family's table never closes on somebody.
 */
export const RIDDLES_DIR = 'content/riddles';
export const RIDDLES_FLAG = 'ramadan_nights';
export const OPENS_AT_HOUR = 19;
const ZONE = 'Africa/Cairo';
const DAY_MS = 86_400_000;

/** `verse`: a rhymed riddle. `hidden`: a picture under tiles. `where`: a place and a pin. */
export type RiddleKind = 'verse' | 'hidden' | 'where';

export interface RiddleNight {
  night: number;
  kind: RiddleKind;
  /** The answer in words. */
  answer: string;
  /** `verse`: its lines. */
  text?: string;
  /** `verse`, `hidden`: the four choices, `answer` among them. */
  options?: string[];
  /** `verse`: what is drawn beside the answer. */
  emoji?: string;
  /** `verse`: a line to read once it is answered. */
  fact?: string;
  /** `hidden`, `where`: the picture's asset, one the catalogue seeds. */
  asset?: string;
  /** `where`: the place. */
  point?: { lat: number; lng: number };
}

export interface RiddleSeasonFile {
  slug: string;
  lang: string;
  title: string;
  /** The first night as it is expected; an admin sets the real one (`RiddleSeason`). */
  firstNight: string;
  nights: RiddleNight[];
}

let cached: RiddleSeasonFile[] | undefined;

/** Every season in the image, read once. */
export function riddleSeasons(root = repoRoot(__dirname)): RiddleSeasonFile[] {
  if (cached) return cached;
  const dir = resolve(root, RIDDLES_DIR);
  cached = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .sort()
        .map(
          (f) =>
            JSON.parse(
              readFileSync(resolve(dir, f), 'utf8'),
            ) as RiddleSeasonFile,
        )
    : [];
  return cached;
}

/** When `hour` strikes in Cairo on the day `days` after `date` (`YYYY-MM-DD`). */
export function cairoInstant(date: string, days: number, hour: number): Date {
  const wall = Date.parse(`${date}T00:00:00Z`) + days * DAY_MS;
  const asUtc = wall + hour * 3_600_000;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: ZONE,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
  }).formatToParts(new Date(asUtc));
  const n = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const shown = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'));
  return new Date(asUtc - (shown - asUtc));
}

export const nightOpensAt = (firstNight: string, night: number): Date =>
  cairoInstant(firstNight, night - 1, OPENS_AT_HOUR);

/** The night that is open at `now`: 0 before the first, `nights + 1` once the last has closed. */
export function nightAt(firstNight: string, nights: number, now: Date): number {
  let night = 0;
  while (night <= nights && now >= nightOpensAt(firstNight, night + 1))
    night += 1;
  return night;
}

/** The choices in an order that says nothing, each under an id that says nothing. */
function choicesOf(slug: string, n: RiddleNight) {
  const options = (n.options ?? [])
    .map((text) => ({
      text,
      rank: createHash('sha256')
        .update(`${slug}:${n.night}:${text}`)
        .digest('hex'),
    }))
    .sort((a, b) => (a.rank < b.rank ? -1 : 1))
    .map(({ text }, i) => ({ id: 'abcd'[i], text }));
  return {
    options,
    correctOptionId: options.find((o) => o.text === n.answer)?.id,
  };
}

/** A night as a quiz of one question, so it is checked, sent and drawn like any other. */
export function riddleDocument(
  season: Pick<RiddleSeasonFile, 'slug'>,
  n: RiddleNight,
): QuizDocument {
  const id = `n${n.night}`;
  const media = n.asset
    ? [{ id: 'p1', assetId: n.asset, kind: 'image' as const }]
    : undefined;
  if (n.kind === 'where')
    return {
      version: 1,
      format: 'MAP',
      settings: { defaultInput: 'point_map', allowedInputs: ['point_map'] },
      mapAssetId: 'map-world',
      regions: [],
      media,
      items: [
        {
          id,
          prompt: { kind: 'image', mediaId: 'p1' },
          input: { kind: 'point_map', correctPoint: n.point },
          explanation: n.answer,
        },
      ],
    };
  return {
    version: 1,
    format: 'MULTIPLE_CHOICE',
    settings: { defaultInput: 'mcq', allowedInputs: ['mcq'] },
    ...(media && { media }),
    items: [
      {
        id,
        prompt: media
          ? { kind: 'image', mediaId: 'p1' }
          : { kind: 'text', text: n.text },
        input: { kind: 'mcq', ...choicesOf(season.slug, n) },
        ...(n.fact && { explanation: n.fact }),
      },
    ],
  };
}

/** A whole night's points, and the time over which a hidden picture shows itself. */
export const NIGHT_POINTS = 100;
export const HIDDEN_SECONDS = 20;
/** How far a pin can be and still earn something, as in the game «فين ده؟». */
export const WHERE_REACH_KM = 3000;

export function riddlePoints(
  kind: RiddleKind,
  input: { closeness: number; latencyMs: number; late: boolean },
): number {
  if (input.closeness <= 0) return 0;
  let share = 1;
  if (kind === 'where') share = input.closeness;
  // Half for the answer, half for how little of the picture it took.
  if (kind === 'hidden')
    share =
      0.5 +
      0.5 *
        (1 - Math.min(Math.max(input.latencyMs / 1000 / HIDDEN_SECONDS, 0), 1));
  return Math.max(1, Math.round(NIGHT_POINTS * share * (input.late ? 0.5 : 1)));
}
