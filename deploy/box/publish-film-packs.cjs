// Manual release of the two approved house drafts. Run from /app in the API
// container. The fingerprints bind the operation to the reviewed versions.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { PrismaClient } = require('@prisma/client');
const { storageFromSettings } = require('./dist/src/media/storage');
const {
  bankSchemaErrors,
  partyPackProblems,
} = require('./dist/src/catalog/catalog');
const {
  catalogDocFields,
  publishCatalogVersion,
  stableJson,
  CATALOG_TX,
} = require('./dist/src/catalog/catalog-publish');
const {
  validateDocumentSemantics,
  computeAnswerKeys,
  sanitizeDocument,
} = require('./dist/src/quiz/quiz-document');
const {
  bankPool,
  drawFromBank,
  roundDocument,
  roundKeys,
} = require('./dist/src/quiz/bank-draw');
const {
  JsonSchemaService,
} = require('./dist/src/common/schema/json-schema.service');
const { checkContent } = require('./dist/src/content-policy/content-policy');
const { quranIndex } = require('./dist/src/content-policy/quran-corpus');
const approved = {
  'film-stills-before-2000':
    'a5d6684c4fc2b1fb59510d86e141872b0394a822f510d3af6e79a55fb655c9f6',
  'film-stills-after-2000':
    'f03a76f2029e1f15995776d321d0e60bcdbd38438c7e83c61f6d5fb4c5cceb7c',
};
const images =
  '3c12119e4ffa16418d72ddae3d8853463b21586c53d3015f8b9f320b11132a3f';
const hash = (b) => createHash('sha256').update(b).digest('hex');
const sizes = ['1600', '800', 'thumb'];
const schema = new JsonSchemaService();
const db = new PrismaClient();
let stage = 'load';

async function load(tx) {
  const rows = await tx.quiz.findMany({
    where: {
      author: { username: 'lamma' },
      tags: { hasSome: Object.keys(approved) },
    },
    select: {
      id: true,
      title: true,
      description: true,
      tags: true,
      status: true,
      format: true,
      authorId: true,
      isPremium: true,
      drawCount: true,
      itemCount: true,
      publishedVersion: true,
      draftVersion: true,
      versions: {
        where: { version: 1 },
        select: {
          doc: true,
          answerKeys: true,
          itemCount: true,
          publishedAt: true,
        },
      },
    },
  });
  assert.equal(rows.length, 2);
  const packs = Object.entries(approved).map(([tag, digest]) => {
    const q = rows.find((r) => r.tags.includes(tag));
    assert(
      q?.isPremium &&
        q.drawCount === 10 &&
        q.itemCount === 500 &&
        q.format === 'CLASSIC',
    );
    const { title, description, tags } = q;
    const [v] = q.versions;
    const content = { title, description, tags, doc: v.doc };
    assert.equal(hash(stableJson(content)), digest);
    assert.equal(v.itemCount, 500);
    return { ...q, tag, ...v };
  });
  const live = packs.every(
    (q) => q.status === 'FEATURED' && q.publishedVersion === 1 && q.publishedAt,
  );
  assert(
    live ||
      packs.every(
        (q) =>
          q.status === 'DRAFT' &&
          q.publishedVersion === 0 &&
          q.draftVersion === 1 &&
          !q.publishedAt,
      ),
  );
  const ids = packs.flatMap((q) => q.doc.media.map((m) => m.assetId));
  assert.equal(new Set(ids).size, 1000);
  const assets = await tx.mediaAsset.findMany({
    where: {
      id: { in: ids },
      ownerId: packs[0].authorId,
      status: live ? 'READY' : 'PENDING',
      kind: 'IMAGE',
      mime: 'image/webp',
    },
    select: {
      id: true,
      variants: true,
      s3Key: true,
      moderation: true,
      error: true,
    },
  });
  assert.equal(assets.length, 1000);
  const index = new Map(assets.map((a) => [a.id, a]));
  return { live, packs, assets: ids.map((id) => index.get(id)) };
}

function checkPack(q, live) {
  const { title, description, tags, doc } = q;
  assert.deepEqual(doc.settings.allowedInputs, ['typed']);
  assert(
    doc.items.length === 500 &&
      doc.items.every(
        (i) =>
          i.prompt.kind === 'image' &&
          i.input.kind === 'typed' &&
          i.answer.canonical,
      ),
  );
  assert.deepEqual(
    bankSchemaErrors(doc, (d) => schema.validate('quiz-document', d)),
    [],
  );
  assert.deepEqual(validateDocumentSemantics(doc), []);
  assert.deepEqual(partyPackProblems(doc.format, doc), []);
  const report = checkContent({ title, description, tags, doc }, quranIndex());
  assert.equal(
    report.blocked.length + report.review.length + report.changes.length,
    0,
  );
  if (live) {
    assert.deepEqual(q.answerKeys, computeAnswerKeys(doc, q.answerKeys.salt));
    const ids = drawFromBank(bankPool(doc, 'MEDIUM'), {}, 10);
    const round = sanitizeDocument(roundDocument(doc, ids));
    assert.equal(round.media.length, 10);
    assert.equal(Object.keys(roundKeys(q.answerKeys, ids).items).length, 10);
    assert(
      round.items.length === 10 &&
        round.items.every(
          (i) => i.input.kind === 'typed' && !i.answer && !i.input.options,
        ),
    );
  }
}

// Read through the same URL used by the player. A CDN can serve ordinary
// catalogue keys but may reject the KMS-encrypted private staging prefix.
async function readUrl(storage, key) {
  const url = await storage.publicUrl(key, 600);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(15000),
        redirect: 'error',
      });
      if (res.ok) return Buffer.from(await res.arrayBuffer());
      await res.body?.cancel();
      throw new Error('Delivery HTTP ' + res.status);
    } catch (err) {
      if (attempt === 2) throw err;
      await new Promise((ok) => setTimeout(ok, 500));
    }
  }
}

async function checkMedia(storage, state) {
  const { assets, live } = state;
  const sums = [];
  for (let i = 0; i < assets.length; i += 4) {
    const batch = await Promise.all(
      assets.slice(i, i + 4).map(async (a) => {
        assert(!a.error && !a.moderation);
        assert.equal(a.s3Key, a.variants['1600']);
        const digests = await Promise.all(
          sizes.map(async (size) => {
            const key = a.variants[size];
            if (!live)
              assert.match(
                key,
                /^drafts\/[a-f0-9]{64}\/(1600|800|thumb)\.webp$/,
              );
            assert(key.endsWith('/' + size + '.webp'));
            const b = live
              ? await readUrl(storage, key)
              : await storage.get(key);
            return hash(b);
          }),
        );
        return [a.id, ...digests];
      }),
    );
    sums.push(...batch);
  }
  assert.equal(hash(JSON.stringify(sums)), images);
  console.log('Verified 3000 WebP files against the approved images');
  if (live) return;
  const cdn = !!process.env.MEDIA_PUBLIC_URL;
  for (let i = 0; i < assets.length; i += 4) {
    await Promise.all(
      assets.slice(i, i + 4).map(async (a, j) => {
        await Promise.all(
          sizes.map(async (size, k) => {
            const key = a.variants[size];
            const digest = sums[i + j][k + 1];
            if (cdn) {
              // Content-addressed names make retries safe and leave the originals intact.
              const target =
                'catalog/' + a.id + '/' + digest + '/' + size + '.webp';
              const b = await storage.get(key);
              assert.equal(hash(b), digest);
              if (!(await storage.head(target)))
                await storage.put(target, b, 'image/webp');
              a.variants[size] = target;
            }
            assert.equal(
              hash(await readUrl(storage, a.variants[size])),
              digest,
            );
          }),
        );
      }),
    );
  }
  console.log('Verified delivery of all 1000 images in three sizes');
}

async function main() {
  const storage = storageFromSettings((k) => process.env[k]);
  assert(process.env.NODE_ENV === 'production' && storage?.kind === 's3');
  await storage.init();
  const state = await load(db);
  for (const q of state.packs) checkPack(q, state.live);
  stage = 'media';
  const before = hash(stableJson(state));
  await checkMedia(storage, state);
  if (!state.live) {
    stage = 'transaction';
    await db.$transaction(
      async (tx) => {
        const fresh = await load(tx);
        assert.equal(hash(stableJson(fresh)), before);
        if (process.env.MEDIA_PUBLIC_URL) {
          for (const { id, variants } of state.assets)
            await tx.mediaAsset.update({
              where: { id },
              data: { variants, s3Key: variants['1600'] },
              select: { id: true },
            });
        }
        const result = await tx.mediaAsset.updateMany({
          where: {
            id: { in: state.assets.map((a) => a.id) },
            ownerId: state.packs[0].authorId,
            status: 'PENDING',
          },
          data: { status: 'READY' },
        });
        assert.equal(result.count, 1000);
        const now = new Date();
        for (const q of fresh.packs) {
          const n = await publishCatalogVersion(tx, q.id, q.doc, {
            ...catalogDocFields({
              doc: q.doc,
              file: { drawCount: q.drawCount },
            }),
            publishedAt: now,
            featuredAt: now,
            status: 'FEATURED',
            isPremium: true,
          });
          assert.equal(n, 1);
        }
        const published = await load(tx);
        assert(published.live);
        for (const q of published.packs) checkPack(q, true);
      },
      { ...CATALOG_TX, isolationLevel: 'Serializable' },
    );
  }
  stage = 'readback';
  const result = await load(db);
  assert(result.live);
  for (const q of result.packs) {
    checkPack(q, true);
    console.log(q.tag, 'FEATURED premium=true published=1 typed=500 draw=10');
  }
  console.log(
    'Verified 1000 READY media records, both published versions and answer keys',
  );
}
main()
  .catch((e) => {
    console.error(
      'Film publication failed',
      stage,
      e.name,
      e.code,
      e.$metadata?.httpStatusCode,
      /^Delivery HTTP \d+$/.test(e.message) ? e.message : '',
      e.stack?.split('\n').find((l) => l.includes('[eval]:')),
    );
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
