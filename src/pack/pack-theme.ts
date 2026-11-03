/**
 * Theme selection for AI packs. Pure: no I/O, so the scoring is unit-tested and
 * reproducible from a seed. The caller gathers the signals (plays excluding pack
 * plays, recent pack themes, eligible quiz counts, the calendar) and the taxonomy.
 */
import type { Difficulty } from '@prisma/client';

export interface ThemeSubcategory {
  id: string;
  categoryId: string;
  slug: string;
  categorySlug: string;
  nameAr: string;
  nameEn: string;
}

export interface ThemeSignals {
  /** Finished plays per subcategory, pack plays excluded (no feedback loop). */
  plays: Array<{
    subcategoryId: string;
    plays: number;
    correct: number;
    total: number;
  }>;
  /** Subcategory ids served in a pack within the cooldown window. */
  recentThemes: string[];
  /** Eligible (unplayed, public or shelf) quiz count per subcategory id. */
  available: Record<string, number>;
  calendar: { hijriMonth: number | null; hijriDay: number | null };
  /** Optional constraint from the request. */
  categoryId?: string;
}

export type ThemeKind = 'affinity' | 'exploration' | 'calendar' | 'general';

export interface ThemeCandidate {
  subcategoryId: string;
  categoryId: string;
  slug: string;
  categorySlug: string;
  nameAr: string;
  nameEn: string;
  kind: ThemeKind;
  score: number;
  available: number;
  /** Player accuracy in this subcategory, null without plays. */
  accuracy: number | null;
}

/** Deterministic PRNG so the same seed yields the same pack on a retry. */
export function seededRandom(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: T[], rnd: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Calendar hook: Ramadan and the two Eids map to the holiday subcategories. */
export function calendarSlug(
  calendar: ThemeSignals['calendar'],
): string | null {
  const { hijriMonth, hijriDay } = calendar;
  if (hijriMonth === 9) return 'ramadan';
  if (hijriMonth === 10 && hijriDay !== null && hijriDay <= 3) return 'eid';
  if (
    hijriMonth === 12 &&
    hijriDay !== null &&
    hijriDay >= 10 &&
    hijriDay <= 13
  )
    return 'eid';
  return null;
}

/**
 * Up to six candidates: three affinity (what the player plays, favouring a
 * 40–85 % accuracy sweet spot), two exploration (never played, weighted by how
 * much content exists) and one calendar or general-knowledge anchor. Denied and
 * recently served subcategories never appear; nothing without eligible quizzes does.
 */
export function themeCandidates(
  taxonomy: ThemeSubcategory[],
  signals: ThemeSignals,
  seed: string,
  denylist: string[],
): ThemeCandidate[] {
  const rnd = seededRandom(`${seed}:theme`);
  const denied = new Set(denylist);
  const recent = new Set(signals.recentThemes);
  const eligible = taxonomy.filter(
    (s) =>
      !denied.has(s.slug) &&
      !recent.has(s.id) &&
      (signals.available[s.id] ?? 0) > 0 &&
      (!signals.categoryId || s.categoryId === signals.categoryId),
  );
  if (!eligible.length) return [];
  const byId = new Map(eligible.map((s) => [s.id, s]));
  const stats = new Map(signals.plays.map((p) => [p.subcategoryId, p]));
  const make = (
    s: ThemeSubcategory,
    kind: ThemeKind,
    score: number,
  ): ThemeCandidate => {
    const st = stats.get(s.id);
    const accuracy = st && st.total > 0 ? st.correct / st.total : null;
    return {
      subcategoryId: s.id,
      categoryId: s.categoryId,
      slug: s.slug,
      categorySlug: s.categorySlug,
      nameAr: s.nameAr,
      nameEn: s.nameEn,
      kind,
      score,
      available: signals.available[s.id] ?? 0,
      accuracy,
    };
  };

  const affinity = signals.plays
    .filter((p) => byId.has(p.subcategoryId) && p.plays > 0)
    .map((p) => {
      const acc = p.total > 0 ? p.correct / p.total : 0.5;
      const sweetSpot = acc >= 0.4 && acc <= 0.85 ? 0.5 : 0;
      const score = Math.log2(1 + p.plays) + sweetSpot + rnd() * 0.25;
      return make(byId.get(p.subcategoryId)!, 'affinity', score);
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
  const taken = new Set(affinity.map((c) => c.subcategoryId));

  const playedIds = new Set(signals.plays.map((p) => p.subcategoryId));
  const exploration = shuffle(
    eligible.filter((s) => !playedIds.has(s.id) && !taken.has(s.id)),
    rnd,
  )
    .map((s) =>
      make(
        s,
        'exploration',
        0.5 +
          Math.log2(1 + (signals.available[s.id] ?? 0)) * 0.3 +
          rnd() * 0.25,
      ),
    )
    .sort((a, b) => b.score - a.score)
    .slice(0, 2);
  exploration.forEach((c) => taken.add(c.subcategoryId));

  const anchors: ThemeCandidate[] = [];
  const holiday = calendarSlug(signals.calendar);
  const holidaySub = holiday
    ? eligible.find((s) => s.slug === holiday && !taken.has(s.id))
    : undefined;
  if (holidaySub) anchors.push(make(holidaySub, 'calendar', 2.5));
  else {
    const general = eligible.find(
      (s) => s.slug === 'general-knowledge' && !taken.has(s.id),
    );
    if (general) anchors.push(make(general, 'general', 0.75 + rnd() * 0.25));
  }

  const all = [...affinity, ...exploration, ...anchors];
  if (!all.length) {
    // Nothing played and no anchor: pick from whatever exists.
    return shuffle(eligible, rnd)
      .slice(0, 3)
      .map((s) => make(s, 'exploration', 1 + rnd() * 0.25));
  }
  return all.sort((a, b) => b.score - a.score).slice(0, 6);
}

/** The rules pick: highest score, which the seed already perturbed. */
export function pickTheme(candidates: ThemeCandidate[]): ThemeCandidate | null {
  return candidates.length ? candidates[0] : null;
}

/** Target difficulty for a generated quiz from the player's accuracy in the theme. */
export function difficultyFor(accuracy: number | null): Difficulty {
  if (accuracy === null) return 'MEDIUM';
  if (accuracy >= 0.85) return 'HARD';
  if (accuracy >= 0.55) return 'MEDIUM';
  return 'EASY';
}
