/**
 * One-time import from stdin. Run inside the API image. No public catalogue
 * entry, published version or READY asset is created. Never update an
 * existing draft. A repeat run checks the database and every stored byte.
 */
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { PrismaClient } = require('@prisma/client');
const { storageFromSettings } = require('./dist/src/media/storage');
const { bankSchemaErrors } = require('./dist/src/catalog/catalog');
const { validateDocumentSemantics } = require('./dist/src/quiz/quiz-document');
const {
  JsonSchemaService,
} = require('./dist/src/common/schema/json-schema.service');
const { checkContent } = require('./dist/src/content-policy/content-policy');
const { quranIndex } = require('./dist/src/content-policy/quran-corpus');
const hash = (b) => createHash('sha256').update(b).digest('hex');
const digest =
  '250939a4ce3fef11f90d544a5344cf12f04aa578da07e039352827c0cf90b996';
const db = new PrismaClient();

async function main() {
  const input = readFileSync(0);
  assert.equal(hash(input), digest);
  let pos = input.indexOf(10) + 1;
  const { packs, assets } = JSON.parse(input.subarray(0, pos).toString());
  const tags = ['film-stills-before-2000', 'film-stills-after-2000'];
  const schema = new JsonSchemaService();
  assert.equal(packs.length, 2);
  assert.equal(assets.length, 1000);
  const ids = assets.map((a) => a.id);
  assert.equal(new Set(ids).size, 1000);
  assert.deepEqual(
    packs.flatMap((p) => p.doc.media.map((m) => m.assetId)),
    ids,
  );
  for (const [i, p] of packs.entries()) {
    const { doc } = p;
    assert(p.tags.includes(tags[i]));
    assert.equal(doc.items.length, 500);
    assert.equal(doc.format, 'CLASSIC');
    assert.deepEqual(doc.settings.allowedInputs, ['typed']);
    assert(
      doc.items.every(
        (q) =>
          q.input.kind === 'typed' &&
          q.prompt.kind === 'image' &&
          q.answer.canonical,
      ),
    );
    assert.deepEqual(
      bankSchemaErrors(doc, (d) => schema.validate('quiz-document', d)),
      [],
    );
    assert.deepEqual(validateDocumentSemantics(doc), []);
    const report = checkContent(p, quranIndex());
    assert.equal(
      report.blocked.length + report.review.length + report.changes.length,
      0,
    );
  }
  const files = [];
  for (const a of assets) {
    assert.deepEqual(
      a.files.map((f) => f.size),
      ['1600', '800', 'thumb'],
    );
    for (const f of a.files) {
      const b = input.subarray(pos, pos + f.bytes);
      pos += f.bytes;
      assert.equal(hash(b), f.sha);
      files.push({ id: a.id, size: f.size, b });
    }
  }
  assert.equal(pos, input.length);
  const { id: authorId } = await db.user.findUniqueOrThrow({
    where: { username: 'lamma' },
    select: { id: true },
  });
  const { id: categoryId } = await db.category.findUniqueOrThrow({
    where: { slug: 'movies' },
    select: { id: true },
  });
  const { id: subcategoryId } = await db.subcategory.findFirstOrThrow({
    where: { categoryId, slug: 'egyptian-cinema' },
    select: { id: true },
  });
  const { id: defaultModeId } = await db.mode.findUniqueOrThrow({
    where: { slug: 'classic' },
    select: { id: true },
  });
  const where = {
    authorId,
    OR: [
      { tags: { hasSome: tags } },
      { title: { in: packs.map((p) => p.title) } },
    ],
  };
  const existing = await db.quiz.count({ where });
  assert(existing === 0 || existing === 2);
  const assetWhere = { id: { in: ids } };
  const prior = await db.mediaAsset.findMany({
    where: assetWhere,
    select: { id: true, variants: true },
  });
  assert.equal(prior.length, existing ? 1000 : 0);
  const keys = new Map(prior.map((a) => [a.id, a.variants]));
  const data = assets.map((a) => {
    const prefix = 'drafts/' + a.files[0].sha + '/';
    const variants =
      keys.get(a.id) ??
      Object.fromEntries(
        a.files.map((f) => [f.size, prefix + f.size + '.webp']),
      );
    keys.set(a.id, variants);
    return {
      id: a.id,
      ownerId: authorId,
      kind: 'IMAGE',
      mime: 'image/webp',
      status: 'PENDING',
      width: a.width,
      height: a.height,
      bytes: a.files[0].bytes,
      s3Key: variants['1600'],
      variants,
    };
  });
  const storage = storageFromSettings((k) => process.env[k]);
  assert(
    storage && storage.kind === 's3' && process.env.NODE_ENV === 'production',
  );
  await storage.init();
  // Hold back the images as well as the packs. The media endpoints only
  // return READY images. No public cache headers for this private import.
  const { PutObjectCommand } = require('@aws-sdk/client-s3');
  const upload = async (key, b) => {
    try {
      await storage.client.send(
        new PutObjectCommand({
          Bucket: process.env.S3_BUCKET,
          Key: key,
          Body: b,
          ContentType: 'image/webp',
          CacheControl: 'private, no-store',
          ServerSideEncryption: 'aws:kms',
          IfNoneMatch: '*',
        }),
      );
    } catch (err) {
      // Resuming a partial upload is safe only if the readback below matches.
      if (err.$metadata?.httpStatusCode !== 412) throw err;
    }
  };
  for (let i = 0; i < files.length; i += 5) {
    await Promise.all(
      files.slice(i, i + 5).map(async ({ id, size, b }) => {
        const key = keys.get(id)[size];
        if (!existing) await upload(key, b);
        assert((await storage.get(key)).equals(b), 'Stored image differs');
      }),
    );
  }
  console.log('Verified 3000 image renditions against the reviewed files');
  if (!existing)
    await db.$transaction(
      async (tx) => {
        assert.equal(await tx.quiz.count({ where }), 0);
        await tx.mediaAsset.createMany({ data });
        for (const { title, description, tags, doc } of packs) {
          await tx.quiz.create({
            data: {
              authorId,
              title,
              description,
              tags,
              categoryId,
              subcategoryId,
              defaultModeId,
              status: 'DRAFT',
              format: 'CLASSIC',
              lang: 'ar-EG',
              difficulty: 'MEDIUM',
              drawCount: 10,
              itemCount: 500,
              isPremium: true,
              estimatedSeconds: 300,
              versions: { create: { version: 1, doc, itemCount: 500 } },
            },
            select: { id: true },
          });
        }
      },
      { timeout: 60000, isolationLevel: 'Serializable' },
    );
  const quizzes = await db.quiz.findMany({
    where,
    select: {
      id: true,
      title: true,
      isPremium: true,
      status: true,
      drawCount: true,
      itemCount: true,
      publishedVersion: true,
      versions: {
        select: {
          doc: true,
          itemCount: true,
          publishedAt: true,
          version: true,
        },
      },
    },
  });
  assert.equal(quizzes.length, 2);
  for (const p of packs) {
    const q = quizzes.find((q) => q.title === p.title);
    assert(
      q &&
        q.status === 'DRAFT' &&
        q.isPremium &&
        q.itemCount === 500 &&
        q.drawCount === 10 &&
        q.publishedVersion === 0,
    );
    assert.deepEqual(q.versions, [
      { doc: p.doc, itemCount: 500, publishedAt: null, version: 1 },
    ]);
    console.log(
      p.tags.at(-1),
      'DRAFT premium=true typed=500 published=0 draw=10',
    );
    if (process.env.NODE_ENV === 'production') {
      const response = await fetch('http://127.0.0.1:3000/api/quizzes/' + q.id);
      assert.equal(response.status, 404);
    }
  }
  const stored = await db.mediaAsset.findMany({
    where: assetWhere,
    select: Object.fromEntries(Object.keys(data[0]).map((k) => [k, true])),
  });
  const byId = new Map(stored.map((a) => [a.id, a]));
  for (const a of data) assert.deepEqual(byId.get(a.id), a);
  if (process.env.NODE_ENV === 'production')
    for (const suffix of ['', '/cover', '/avatar']) {
      const response = await fetch(
        'http://127.0.0.1:3000/api/media/' + ids[0] + suffix,
        { redirect: 'manual' },
      );
      assert.equal(response.status, 404);
    }
  console.log('Verified 1000 PENDING media records and both premium drafts');
}
main()
  .catch((e) => {
    console.error(
      'Film draft import failed:',
      e.name,
      e.code,
      e.$metadata?.httpStatusCode,
      e.stack?.split('\n').find((l) => l.includes('at main (')),
    );
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
