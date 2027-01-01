import { readFileSync } from 'fs';
import {
  BUCKET_RENDITIONS,
  renditionKey,
  renditionPath,
  type Rendition,
} from '../src/catalog/catalog';
import type { StorageDriver } from '../src/media/storage';

/** Uploads at once: a pack's pictures go up inside its transaction, which has a limit. */
const UPLOADS_AT_ONCE = 8;

/** Puts pictures that are kept in git (`content/media/<id>`) in the bucket, but for the ones already there. */
export async function putRepoMedia(
  storage: StorageDriver,
  root: string,
  assets: Array<{ id: string; bytes?: Partial<Record<Rendition, number>> }>,
): Promise<void> {
  const files = assets.flatMap((a) =>
    BUCKET_RENDITIONS.map((r) => ({ id: a.id, size: a.bytes?.[r], r })),
  );
  for (let i = 0; i < files.length; i += UPLOADS_AT_ONCE)
    await Promise.all(
      files.slice(i, i + UPLOADS_AT_ONCE).map(async ({ id, size, r }) => {
        const key = renditionKey(id, r);
        const stored = await storage.head(key);
        if (stored?.size !== size)
          await storage.put(
            key,
            readFileSync(renditionPath(root, id, r)),
            'image/webp',
          );
      }),
    );
}
