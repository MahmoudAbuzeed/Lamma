import { randomBytes } from 'crypto';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import type { PrismaClient } from '@prisma/client';
import type { Item, QuizDocument } from '../../src/quiz/quiz-document';
import type { MissionTemplate } from '../../src/gamification/daily.service';

type Json = Record<string, any>;

export interface Fixture {
  id: string;
  format: string;
  doc: QuizDocument;
}

export function loadFixture(id: string): Fixture {
  return JSON.parse(
    readFileSync(
      resolve(__dirname, `../../contracts/fixtures/${id}.json`),
      'utf8',
    ),
  ) as Fixture;
}

/** The answer payload that scores `item` correct. */
export function correctPayload(doc: QuizDocument, item: Item): Json {
  const inp = item.input;
  switch (inp.kind) {
    case 'typed':
    case 'handwriting':
    case 'voice':
      return { text: item.answer!.canonical };
    case 'mcq':
      return { optionId: inp.correctOptionId };
    case 'true_false':
      return { value: inp.correct };
    case 'tap_region':
      return { regionId: item.regionId ?? item.poolOptionId };
    case 'emoji':
      return { emoji: inp.correctEmoji };
    case 'slider':
      return { value: inp.correctValue };
    case 'drag_order':
      return {
        order: [...doc.items]
          .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0))
          .map((i) => i.id),
      };
    case 'drag_bucket':
      return {
        assignments: Object.fromEntries(
          doc.items.map((i) => [i.id, i.bucketId]),
        ),
      };
    default:
      return {};
  }
}

export function perfectAnswers(doc: QuizDocument, latencyMs = 900) {
  return doc.items.map((i) => ({
    itemId: i.id,
    payload: correctPayload(doc, i),
    latencyMs,
  }));
}

/** A seeded golden-fixture quiz by fixture id (tagged `fixture:<id>`). */
export async function fixtureQuiz(prisma: PrismaClient, id: string) {
  return prisma.quiz.findFirstOrThrow({
    where: { tags: { has: `fixture:${id}` } },
    select: {
      id: true,
      publishedVersion: true,
      format: true,
      lang: true,
      categoryId: true,
    },
  });
}

/** A user row written straight to the database, for integration specs. */
export async function makeUser(
  prisma: PrismaClient,
  data: Partial<{
    name: string;
    locale: string;
    country: string | null;
    timezone: string;
    isGuest: boolean;
    leaguesEnabled: boolean;
    createdAt: Date;
  }> = {},
) {
  const tag = randomBytes(5).toString('hex');
  return prisma.user.create({
    data: {
      email: `gami-${tag}@test.local`,
      password: 'x',
      name: data.name ?? `Gami ${tag}`,
      isEmailVerified: true,
      ...data,
    },
  });
}

export type MissionEvent = {
  kind: 'play' | 'live_match' | 'showdown_win' | 'comment';
  perfect?: boolean;
  categorySlug?: string | null;
};

/** The narrowest event that advances a mission with this rule. */
export function eventFor(rule: MissionTemplate['rule']): MissionEvent {
  switch (rule.metric) {
    case 'plays':
      return { kind: 'play', perfect: false, categorySlug: null };
    case 'perfect':
      return { kind: 'play', perfect: true, categorySlug: null };
    case 'category_plays':
      return {
        kind: 'play',
        perfect: false,
        categorySlug: rule.category ?? null,
      };
    case 'live_matches':
      return { kind: 'live_match' };
    case 'showdown_wins':
      return { kind: 'showdown_win' };
    case 'comments':
      return { kind: 'comment' };
  }
}

/** Mirrors DailyService.record's matcher, so a spec can predict which missions an event advances. */
export function hits(rule: MissionTemplate['rule'], ev: MissionEvent): boolean {
  switch (rule.metric) {
    case 'plays':
      return ev.kind === 'play';
    case 'perfect':
      return ev.kind === 'play' && !!ev.perfect;
    case 'live_matches':
      return ev.kind === 'live_match';
    case 'showdown_wins':
      return ev.kind === 'showdown_win';
    case 'comments':
      return ev.kind === 'comment';
    case 'category_plays':
      return ev.kind === 'play' && ev.categorySlug === rule.category;
  }
}

export function utcDay(d = new Date()): string {
  return d.toISOString().slice(0, 10);
}

/** Polls `fn` until it returns a truthy value (for work done by queue workers). */
export async function eventually<T>(
  fn: () => Promise<T | null | undefined | false>,
  timeoutMs = 10_000,
  everyMs = 150,
): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, everyMs));
  }
}
