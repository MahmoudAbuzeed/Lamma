import { boardContent, shuffled, type Rng } from './boards';

/**
 * «الفرق فين؟»: a real photo and a copy of it with exactly five things
 * changed. Where they are stays on the server until each is found or the time
 * is up.
 */
export const DIFFERENCES = 5;
export const DIFF_FREEZE_MS = 3000;
/** Both photos are on screen covered for this long, so nobody's come late. */
export const DIFF_READY_MS = 4000;
/** How long a player alone has for one photo. */
export const DIFF_SOLO_MS = 90_000;
/** A thumb is wider than some of the changes. */
const MIN_REACH = 0.055;
const SLACK = 0.012;

/** Fractions: `x` and `r` of the photo's width, `y` of its height. */
export interface Spot {
  x: number;
  y: number;
  r: number;
}

export interface DiffPhoto {
  id: string;
  /** 1 easy, 2 medium, 3 hard: how small and how quiet the changes are. */
  level: 1 | 2 | 3;
  /** What is in the photo, for somebody who cannot see it. */
  alt: string;
  width: number;
  height: number;
  /** The two pictures, in `content/media/<assetId>`. Which one was changed is not said. */
  media: { a: string; b: string };
  bytes: Record<string, Record<'800' | 'thumb', number>>;
  source: string;
  license: string;
  author?: string;
  /** The extra set it belongs to (`src/games/sets.ts`); the game's own photos have none. */
  set?: string;
  spots: Spot[];
}

const allPhotos = (): DiffPhoto[] =>
  boardContent<{ photos: DiffPhoto[] }>('spot-the-difference.json', {
    photos: [],
  }).photos;

/** The game's own photos, or an extra set's. */
export const diffPhotos = (set?: string): DiffPhoto[] =>
  allPhotos().filter((p) => p.set === set);

export const diffPhoto = (id: string): DiffPhoto | undefined =>
  allPhotos().find((p) => p.id === id);

/** The credit under the photo says it was edited, which the licences that ask for a name ask for too. */
export const diffAttribution = (p: DiffPhoto): string =>
  [p.author, p.license, 'edited'].filter(Boolean).join(', ').slice(0, 200);

/** The two pictures as a document names them, for the media service to fill in. */
export const diffMedia = (p: DiffPhoto) => [
  { id: 'a', kind: 'image' as const, assetId: p.media.a },
  { id: 'b', kind: 'image' as const, assetId: p.media.b },
];

/** The change a tap landed on, the nearest when it could be two. */
export function hitSpot(
  p: Pick<DiffPhoto, 'spots' | 'width' | 'height'>,
  tap: { x: number; y: number },
): number | null {
  const tall = p.height / p.width;
  let hit: number | null = null;
  let near = Infinity;
  p.spots.forEach((s, i) => {
    const d = Math.hypot(tap.x - s.x, (tap.y - s.y) * tall);
    if (d <= Math.max(s.r, MIN_REACH) + SLACK && d < near) {
      near = d;
      hit = i;
    }
  });
  return hit;
}

/**
 * The photos of a game, easy to hard. `seen` counts how many of the players
 * have met each one, and the least met come first: a photo is no fun twice.
 */
export function pickPhotos(
  n: number,
  seen: ReadonlyMap<string, number>,
  rng: Rng,
  photos = diffPhotos(),
): DiffPhoto[] {
  return shuffled(photos, rng)
    .sort((a, b) => (seen.get(a.id) ?? 0) - (seen.get(b.id) ?? 0))
    .slice(0, n)
    .sort((a, b) => a.level - b.level);
}

/** A photo played alone: 100 for each change, and the seconds left when all are found. */
export const diffPoints = (found: number, ms: number): number =>
  found * 100 +
  (found === DIFFERENCES
    ? Math.round(Math.max(0, DIFF_SOLO_MS - ms) / 1000) * 5
    : 0);
