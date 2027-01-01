import type { PrismaClient } from '@prisma/client';
import { diffAttribution, diffPhotos } from '../src/boards/differences';
import { renditionKey } from '../src/catalog/catalog';
import { storageFromSettings } from '../src/media/storage';
import { repoRoot } from './paths';
import { putRepoMedia } from './repo-media';
import { CATALOG_AUTHOR_EMAIL } from './seed-system-users';

/** The photos of «الفرق فين؟» (`content/boards/spot-the-difference.json`), two to a pair. */
export async function seedBoards(prisma: PrismaClient): Promise<void> {
  const photos = diffPhotos();
  const owner = await prisma.user.findUnique({
    where: { email: CATALOG_AUTHOR_EMAIL },
    select: { id: true },
  });
  if (!photos.length || !owner) return;
  const assets = photos.flatMap((p) =>
    [p.media.a, p.media.b].map((id) => ({ id, photo: p, bytes: p.bytes[id] })),
  );
  const storage = storageFromSettings((key) => process.env[key]);
  if (storage) {
    await storage.init();
    await putRepoMedia(storage, repoRoot(), assets);
  }
  for (const { id, photo, bytes } of assets) {
    const data = {
      ownerId: owner.id,
      kind: 'IMAGE' as const,
      s3Key: renditionKey(id, '800'),
      mime: 'image/webp',
      bytes: bytes['800'],
      width: photo.width,
      height: photo.height,
      status: 'READY' as const,
      attribution: diffAttribution(photo),
      variants: {
        '800': renditionKey(id, '800'),
        thumb: renditionKey(id, 'thumb'),
      },
    };
    await prisma.mediaAsset.upsert({
      where: { id },
      update: data,
      create: { id, ...data },
    });
  }
  console.log(
    `Seeded ${photos.length} pairs of photos for Spot the difference`,
  );
}
