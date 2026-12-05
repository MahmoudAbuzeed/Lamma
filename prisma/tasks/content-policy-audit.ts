import { Prisma, PrismaClient } from '@prisma/client';
import { writeFileSync } from 'fs';
import { CATALOG_TAG_PREFIX, loadCatalog } from '../../src/catalog/catalog';
import {
  checkContent,
  describeChange,
  describeHit,
  isQuranicCategory,
} from '../../src/content-policy/content-policy';
import {
  COUNTRY_ALIASES,
  isBlockedRegion,
} from '../../src/content-policy/palestine';
import {
  AuditKind,
  AuditPlan,
  auditPlan,
  svgProblems,
} from '../../src/content-policy/policy-audit';
import {
  policyFlags,
  policyNotes,
  policyReport,
} from '../../src/content-policy/policy-report';
import { quranIndex } from '../../src/content-policy/quran-corpus';
import { storageFromSettings } from '../../src/media/storage';
import {
  LAMMA_AI_EMAIL,
  PACK_PROMPT_VERSION,
} from '../../src/pack/pack.constants';
import { PUBLIC_STATUSES } from '../../src/quiz/quiz.service';
import { computeAnswerKeys, QuizDocument } from '../../src/quiz/quiz-document';
import { repoRoot } from '../paths';

/**
 * `npm run db:content-audit -- [--apply] [--unlist] [--vowel] [--list] [--json <file>]`
 *
 * Reads what a database already holds against Lamma's content rules: every
 * published quiz that is not removed (title, description, tags and the
 * published document), the rows the rules' migration converts, and the map
 * drawings in storage. The catalogue's own check runs on its files
 * (`npm run content:policy`); this is for what no file covers.
 *
 * Without `--apply` nothing is written: the task prints what it would do.
 *
 *   --apply    a generated quiz with a certain finding is removed; one written
 *              before the rules, or holding what the generator refuses today,
 *              is dealt into no new pack; a player's quiz gets the findings in
 *              its admin notes (flagged when certain)
 *   --unlist   with --apply: a player's public quiz with a certain finding
 *              leaves the lists and waits in the admins' queue
 *   --vowel    with --apply: ayahs in players' published quizzes get their tashkil
 *   --list     print every finding, not only the counts
 *   --json     write every finding to a file
 */
const PAGE = 200;

interface Line {
  quizId: string;
  kind: AuditKind;
  status: string;
  title: string;
  findings: string[];
  plan: AuditPlan;
}

type Totals = Record<
  'read' | 'certain' | 'doubtful' | 'unvowelled' | keyof AuditPlan,
  number
>;

const totals = (): Totals => ({
  read: 0,
  certain: 0,
  doubtful: 0,
  unvowelled: 0,
  remove: 0,
  stale: 0,
  note: 0,
  unlist: 0,
  vowel: 0,
});

const json = (value: unknown) => value as Prisma.InputJsonValue;

async function auditQuizzes(
  prisma: PrismaClient,
  flags: { apply: boolean; unlist: boolean; vowel: boolean },
): Promise<{ lines: Line[]; byKind: Record<AuditKind, Totals> }> {
  const index = quranIndex();
  const ai = await prisma.user.findUnique({
    where: { email: LAMMA_AI_EMAIL },
    select: { id: true },
  });
  const byKind: Record<AuditKind, Totals> = {
    catalogue: totals(),
    ai_shelf: totals(),
    player: totals(),
  };
  const lines: Line[] = [];
  let cursor: string | undefined;
  for (;;) {
    const quizzes = await prisma.quiz.findMany({
      where: { status: { not: 'REMOVED' }, publishedVersion: { gt: 0 } },
      orderBy: { id: 'asc' },
      take: PAGE,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      select: {
        id: true,
        title: true,
        description: true,
        tags: true,
        status: true,
        authorId: true,
        publishedVersion: true,
        draftVersion: true,
        reviewNotes: true,
        category: { select: { slug: true } },
        subcategory: { select: { slug: true } },
      },
    });
    if (!quizzes.length) break;
    cursor = quizzes[quizzes.length - 1].id;
    for (const quiz of quizzes) {
      const version = await prisma.quizVersion.findUnique({
        where: {
          quizId_version: { quizId: quiz.id, version: quiz.publishedVersion },
        },
        select: { doc: true },
      });
      if (!version) continue;
      const kind: AuditKind = quiz.tags.some((t) =>
        t.startsWith(CATALOG_TAG_PREFIX),
      )
        ? 'catalogue'
        : quiz.authorId === ai?.id
          ? 'ai_shelf'
          : 'player';
      const meta = {
        title: quiz.title,
        description: quiz.description,
        tags: quiz.tags,
        quranic: isQuranicCategory(quiz.category?.slug, quiz.subcategory?.slug),
      };
      const result = checkContent(
        { doc: version.doc as unknown as QuizDocument, ...meta },
        index,
      );
      const notes = (quiz.reviewNotes ?? {}) as Record<string, unknown>;
      const plan = auditPlan(
        {
          kind,
          isPublic: PUBLIC_STATUSES.includes(quiz.status),
          verdict:
            typeof notes.verdict === 'string' ? notes.verdict : undefined,
          promptVersion:
            typeof notes.promptVersion === 'number'
              ? notes.promptVersion
              : undefined,
        },
        result,
        { promptVersion: PACK_PROMPT_VERSION, ...flags },
      );
      const sum = byKind[kind];
      sum.read += 1;
      if (result.blocked.length) sum.certain += 1;
      if (result.review.length) sum.doubtful += 1;
      if (result.changes.length) sum.unvowelled += 1;
      for (const key of Object.keys(plan) as (keyof AuditPlan)[])
        if (plan[key]) sum[key] += 1;
      const findings = [
        ...result.blocked.map((h) => `certain  ${describeHit(h)}`),
        ...result.review.map((h) => `doubtful ${describeHit(h)}`),
        ...result.changes.map((c) => `tashkil  ${describeChange(c)}`),
      ];
      if (findings.length || Object.values(plan).some(Boolean))
        lines.push({
          quizId: quiz.id,
          kind,
          status: quiz.status,
          title: quiz.title,
          findings,
          plan,
        });
      if (!flags.apply) continue;

      const policy = policyNotes(policyReport(result), new Date());
      if (plan.remove) {
        await prisma.quiz.update({
          where: { id: quiz.id },
          data: {
            status: 'REMOVED',
            removedAt: new Date(),
            reviewNotes: json({ ...notes, policy, verdict: 'flag' }),
          },
        });
        continue;
      }
      if (plan.stale) {
        await prisma.quiz.update({
          where: { id: quiz.id },
          data: { reviewNotes: json({ ...notes, policy, verdict: 'stale' }) },
        });
        continue;
      }
      if (plan.note || plan.unlist)
        await prisma.quiz.update({
          where: { id: quiz.id },
          data: {
            ...(plan.unlist && { status: 'REVIEW' }),
            reviewNotes: json({
              ...notes,
              policy,
              ...(policyFlags(policy) && { verdict: 'flag' }),
            }),
          },
        });
      if (plan.vowel && result.doc) {
        const doc = result.doc;
        await prisma.quizVersion.update({
          where: {
            quizId_version: { quizId: quiz.id, version: quiz.publishedVersion },
          },
          data: { doc: json(doc), answerKeys: json(computeAnswerKeys(doc)) },
        });
        // The draft the author edits next starts from the same words.
        const draft = await prisma.quizVersion.findUnique({
          where: {
            quizId_version: { quizId: quiz.id, version: quiz.draftVersion },
          },
          select: { doc: true },
        });
        const next =
          draft && quiz.draftVersion !== quiz.publishedVersion
            ? checkContent(
                { doc: draft.doc as unknown as QuizDocument, ...meta },
                index,
              )
            : null;
        if (next?.doc && next.changes.length)
          await prisma.quizVersion.update({
            where: {
              quizId_version: { quizId: quiz.id, version: quiz.draftVersion },
            },
            data: { doc: json(next.doc) },
          });
      }
    }
  }
  return { lines, byKind };
}

/** What the rules' migration and the seeds should have left behind. */
async function auditState(prisma: PrismaClient): Promise<string[]> {
  const problems: string[] = [];
  const codes = Object.keys(COUNTRY_ALIASES);
  const [users, entries] = await Promise.all([
    prisma.user.count({
      where: { country: { in: codes, mode: 'insensitive' } },
    }),
    prisma.leaderboardEntry.count({
      where: { country: { in: codes, mode: 'insensitive' } },
    }),
  ]);
  if (users)
    problems.push(`${users} users with a country code Lamma does not keep`);
  if (entries)
    problems.push(
      `${entries} leaderboard rows with a country code Lamma does not keep`,
    );

  const index = quranIndex();
  const badges = await prisma.badgeDefinition.findMany({
    where: { isActive: true },
    select: {
      slug: true,
      nameAr: true,
      nameEn: true,
      descriptionAr: true,
      descriptionEn: true,
    },
  });
  for (const badge of badges) {
    const { blocked } = checkContent({ tags: Object.values(badge) }, index);
    if (blocked.length)
      problems.push(`active badge ${badge.slug}: ${describeHit(blocked[0])}`);
  }

  const slugs = new Set(loadCatalog(repoRoot()).map((entry) => entry.slug));
  const seeded = await prisma.quiz.findMany({
    where: { status: { not: 'REMOVED' }, tags: { isEmpty: false } },
    select: { id: true, tags: true },
  });
  for (const quiz of seeded) {
    const tag = quiz.tags.find((t) => t.startsWith(CATALOG_TAG_PREFIX));
    const slug = tag?.slice(CATALOG_TAG_PREFIX.length);
    if (slug && !slugs.has(slug))
      problems.push(
        `quiz ${quiz.id} (${slug}) left the catalogue and is not removed`,
      );
  }

  const storage = storageFromSettings((key) => process.env[key]);
  if (storage) await storage.init();
  const maps = await prisma.mapAsset.findMany({
    select: { slug: true, svgKey: true, regions: true },
  });
  for (const map of maps) {
    const regions = Object.keys((map.regions ?? {}) as object);
    for (const id of regions.filter(isBlockedRegion))
      problems.push(`map ${map.slug}: region ${id} in its list`);
    if (!storage) continue;
    try {
      const svg = (await storage.get(map.svgKey)).toString('utf8');
      for (const problem of svgProblems(svg))
        problems.push(`map ${map.slug} drawing (${map.svgKey}): ${problem}`);
    } catch {
      console.log(
        `  map ${map.slug}: no drawing at ${map.svgKey} in storage, not read`,
      );
    }
  }
  if (!storage)
    console.log('  storage is not configured: map drawings not read');
  return problems;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const has = (flag: string) => argv.includes(`--${flag}`);
  const out = has('json') ? argv[argv.indexOf('--json') + 1] : undefined;
  const flags = {
    apply: has('apply'),
    unlist: has('unlist'),
    vowel: has('vowel'),
  };
  if ((flags.unlist || flags.vowel) && !flags.apply)
    console.log(
      '--unlist and --vowel write only with --apply: this is a dry run.',
    );
  let host = 'unknown';
  try {
    const url = new URL(process.env.DATABASE_URL ?? '');
    host = `${url.hostname}${url.pathname}`;
  } catch {
    // Printed as unknown.
  }
  console.log(
    `Content rules audit of ${host}: ${flags.apply ? 'APPLYING' : 'dry run, nothing is written'}`,
  );

  const prisma = new PrismaClient();
  try {
    const { lines, byKind } = await auditQuizzes(prisma, flags);
    const done = flags.apply ? '' : ' (would be)';
    for (const kind of Object.keys(byKind) as AuditKind[]) {
      const t = byKind[kind];
      console.log(
        `${kind.padEnd(9)} ${String(t.read).padStart(6)} read: ${t.certain} with a certain finding, ${t.doubtful} with a doubtful one, ${t.unvowelled} with an ayah without tashkil`,
      );
      const acts = (['remove', 'stale', 'note', 'unlist', 'vowel'] as const)
        .filter((key) => t[key])
        .map((key) => `${t[key]} ${key}`);
      if (acts.length) console.log(`          ${acts.join(', ')}${done}`);
    }
    if (has('list'))
      for (const line of lines) {
        const acts = Object.entries(line.plan)
          .filter(([, on]) => on)
          .map(([key]) => key);
        console.log(
          `\n${line.kind} ${line.quizId} [${line.status}] ${line.title}${acts.length ? ` → ${acts.join(', ')}` : ''}`,
        );
        for (const finding of line.findings) console.log(`   ${finding}`);
      }
    console.log('\nState:');
    const state = await auditState(prisma);
    for (const problem of state) console.log(`  ${problem}`);
    if (!state.length) console.log('  as the rules leave it');
    if (out) {
      writeFileSync(out, JSON.stringify({ byKind, lines, state }, null, 1));
      console.log(`\nwrote ${out}`);
    }
    const open =
      state.length +
      byKind.catalogue.certain +
      (flags.apply ? 0 : byKind.ai_shelf.certain);
    if (open) process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
