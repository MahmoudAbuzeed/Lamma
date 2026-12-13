/** Catalog ownership is per bank: equal question IDs do not transfer ownership. */
export type BankOwners = Map<string, Set<string>>;

interface OwnershipTopic {
  slug: string;
  into?: string;
  exclude?: Record<string, string>;
}

interface OwnershipManifest {
  topics: OwnershipTopic[];
  exclude?: Record<string, string>;
}

export function bankOwner(manifest: OwnershipManifest, slug: string): string {
  const seen = new Set<string>();
  for (;;) {
    if (seen.has(slug)) throw new Error(`Cyclic bank fold: ${slug}`);
    seen.add(slug);
    const topic = manifest.topics.find((t) => t.slug === slug);
    if (!topic) throw new Error(`Unknown bank topic: ${slug}`);
    if (!topic.into) return slug;
    slug = topic.into;
  }
}

/** Global exclusions retain their meaning; a topic exclusion affects only its bank. */
export function bankExclusion(
  manifest: OwnershipManifest,
  slug: string,
  id: string,
): string | undefined {
  return (
    manifest.exclude?.[id] ??
    manifest.topics.find((t) => t.slug === slug)?.exclude?.[id] ??
    manifest.topics.find((t) => t.slug === bankOwner(manifest, slug))
      ?.exclude?.[id]
  );
}

export function registerBankOwner(
  owners: BankOwners,
  id: string,
  slug: string,
): void {
  const banks = owners.get(id) ?? new Set<string>();
  banks.add(slug);
  owners.set(id, banks);
}

/** Handmade quizzes can share fixture IDs; topic banks must have global ownership. */
export function catalogBankOwners(
  entries: { slug: string; doc: { items: { id: string }[] } }[],
): BankOwners {
  const owners: BankOwners = new Map();
  for (const entry of entries.filter((e) => e.slug.startsWith('topic-')))
    for (const item of entry.doc.items)
      registerBankOwner(owners, item.id, entry.slug);
  return owners;
}

export function ownsBankItem(
  owners: BankOwners,
  slug: string,
  id: string,
): boolean {
  return owners.get(id)?.has(slug) ?? false;
}

export function assertUniqueBankOwners(owners: BankOwners): void {
  const conflicts = [...owners]
    .filter(([, banks]) => banks.size > 1)
    .map(([id, banks]) => `${id}: ${[...banks].join(', ')}`);
  if (conflicts.length)
    throw new Error(
      `Questions shipped in multiple banks:\n${conflicts.join('\n')}`,
    );
}

/** Keep manifest/file order within each pass, while reading actual shipped copies first. */
export function shippedQuestionsFirst<T extends { id: string; slug: string }>(
  manifest: OwnershipManifest,
  questions: T[],
  owners: BankOwners,
): T[] {
  const destinations = new Map(
    manifest.topics.map((t) => [t.slug, bankOwner(manifest, t.slug)]),
  );
  const shipped = (q: T) =>
    ownsBankItem(owners, destinations.get(q.slug)!, q.id);
  return [
    ...questions.filter(shipped),
    ...questions.filter((q) => !shipped(q)),
  ];
}

export function assertBankIdsPreserved(
  manifest: OwnershipManifest,
  owners: BankOwners,
  slug: string,
  listed: Set<string>,
): void {
  const missing = [...owners]
    .filter(
      ([id, banks]) =>
        banks.has(slug) &&
        !listed.has(id) &&
        !bankExclusion(manifest, slug, id),
    )
    .map(([id]) => id);
  if (missing.length)
    throw new Error(
      `${slug}: shipped IDs missing without exclusion: ${missing.join(', ')}`,
    );
}
