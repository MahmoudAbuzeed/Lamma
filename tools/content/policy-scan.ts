/**
 * Reads the whole catalogue (content/catalog) against Lamma's content rules
 * and prints what it finds: certain hits, signs a reader judges (and how many
 * no reader has kept yet), and ayahs not yet written with their tashkil.
 *
 *   npx ts-node -P tsconfig.seed.json tools/content/policy-scan.ts [options] [slug…]
 *
 *   --list block|review|ayah|open|all   print every hit of that kind (default: counts only);
 *                                  `open` is what the catalogue check would refuse
 *   --code <code>                  only hits with this code (israel_named, other_god, …)
 *   --json <file>                  write every hit to a file
 *   --fix                          write the tashkil into the quizzes made by hand
 *                                  (a bank gets its own from `content:bank assemble`)
 *
 * Exit code 1 when anything is open: a certain hit, an ayah that is not the
 * mushaf's wording or has no tashkil, or a sign no reader kept.
 */
import { readFileSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import {
  CATALOG_DIR,
  loadCatalog,
  loadPolicyKept,
  policyProblems,
} from '../../src/catalog/catalog';
import {
  PolicyChange,
  PolicyHit,
  checkContent,
  isQuranicCategory,
} from '../../src/content-policy/content-policy';
import { quranIndex } from '../../src/content-policy/quran-corpus';

const ROOT = resolve(__dirname, '../..');
/** Options that take no value. */
const FLAGS = ['fix'];

/**
 * Writes each ayah's tashkil into a quiz.json, text for text, so the file
 * keeps its layout. A text found twice, or not as it stands, is left alone.
 */
function fix(slug: string, changes: PolicyChange[]): number {
  const path = resolve(ROOT, CATALOG_DIR, slug, 'quiz.json');
  let text = readFileSync(path, 'utf8');
  let done = 0;
  for (const change of changes) {
    const from = JSON.stringify(change.before);
    if (!change.before || text.split(from).length !== 2) {
      console.log(`   by hand: ${change.itemId ?? change.path}`);
      continue;
    }
    text = text.replace(from, () => JSON.stringify(change.after));
    done += 1;
  }
  if (done) writeFileSync(path, text);
  return done;
}

function main(): void {
  const argv = process.argv.slice(2);
  const options: Record<string, string> = {};
  const slugs: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].startsWith('--') ? argv[i].slice(2) : '';
    if (FLAGS.includes(name)) options[name] = 'yes';
    else if (name) options[name] = argv[++i] ?? '';
    else slugs.push(argv[i]);
  }
  const list = options.list ?? '';
  const index = quranIndex();
  const entries = loadCatalog(ROOT).filter(
    (e) => !slugs.length || slugs.includes(e.slug),
  );
  const kept = loadPolicyKept(ROOT);
  const all: Record<string, unknown>[] = [];
  const totals = {
    items: 0,
    block: 0,
    review: 0,
    ayah: 0,
    unvowelled: 0,
    fixed: 0,
    open: 0,
  };
  const byCode = new Map<string, number>();

  for (const entry of entries) {
    const result = checkContent(
      {
        doc: entry.doc,
        title: entry.file.title,
        description: entry.file.description,
        tags: entry.file.tags,
        quranic: isQuranicCategory(entry.file.category, entry.file.subcategory),
      },
      index,
    );
    const textOf = (path: string): string => {
      const m = /^items\[(\d+)\]/.exec(path);
      if (!m) return '';
      const item = entry.doc.items[Number(m[1])];
      const right =
        item.input?.options?.find((o) => o.id === item.input.correctOptionId)
          ?.text ??
        item.answer?.canonical ??
        '';
      return `${item.prompt?.text ?? ''} → ${right}${item.explanation ? ` [${item.explanation}]` : ''}`;
    };
    const wanted = (hit: PolicyHit) =>
      !options.code || hit.code === options.code;
    const hits = [...result.blocked, ...result.review].filter(wanted);
    const block = hits.filter((h) => h.level === 'block');
    const ayah = hits.filter((h) => h.rule === 'ayah');
    const review = hits.filter(
      (h) => h.level === 'review' && h.rule !== 'ayah',
    );
    const changes: PolicyChange[] = options.code ? [] : result.changes;
    for (const hit of hits)
      byCode.set(hit.code, (byCode.get(hit.code) ?? 0) + 1);
    totals.items += entry.doc.items.length;
    totals.block += block.length;
    totals.review += review.length;
    totals.ayah += ayah.length;
    const fixed =
      options.fix && entry.file.drawCount == null && changes.length
        ? fix(entry.slug, changes)
        : 0;
    totals.unvowelled += changes.length - fixed;
    totals.fixed += fixed;
    const open = policyProblems(entry, kept[entry.slug]);
    totals.open += Math.max(0, open.length - fixed);
    if (list === 'open') open.forEach((line) => console.log(`   ${line}`));
    if (block.length || review.length || ayah.length || changes.length)
      console.log(
        `${entry.slug.padEnd(34)} block ${String(block.length).padStart(3)}  review ${String(review.length).padStart(3)}  ayah ${String(ayah.length).padStart(3)}  unvowelled ${String(changes.length).padStart(3)}`,
      );
    const show = (hit: PolicyHit) =>
      console.log(
        `   ${hit.code} «${hit.term ?? ''}» ${hit.itemId ?? hit.path}: ${textOf(hit.path)}`,
      );
    if (list === 'block' || list === 'all') block.forEach(show);
    if (list === 'review' || list === 'all') review.forEach(show);
    if (list === 'ayah' || list === 'all') {
      ayah.forEach(show);
      for (const change of changes)
        console.log(
          `   vowel ${change.itemId ?? change.path}: ${change.before}\n      → ${change.after}`,
        );
    }
    for (const hit of hits)
      all.push({ slug: entry.slug, ...hit, text: textOf(hit.path) });
    for (const change of changes) all.push({ slug: entry.slug, ...change });
  }

  console.log(
    `\n${entries.length} quizzes, ${totals.items} items: ${totals.block} certain hits, ${totals.review + totals.ayah} signs read by a reader (${totals.ayah} on an ayah), ${totals.unvowelled} ayahs without tashkil${totals.fixed ? `, ${totals.fixed} written` : ''}; ${totals.open} open`,
  );
  console.log(
    [...byCode.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([code, n]) => `${code} ${n}`)
      .join(', '),
  );
  if (options.json) writeFileSync(options.json, JSON.stringify(all, null, 1));
  if (totals.block || totals.unvowelled || totals.open) process.exitCode = 1;
}

main();
