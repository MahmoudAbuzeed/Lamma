import { execFileSync } from 'child_process';
import { existsSync } from 'fs';
import { mkdir } from 'fs/promises';
import { resolve } from 'path';
import { PrismaClient } from '@prisma/client';
import sharp from 'sharp';

/**
 * Placeholder media for the golden fixtures (local and CI only) and the bundled
 * SVG map assets. Real uploads go through the media module.
 */
export const MAP_ASSETS = [
  {
    id: 'map-world',
    slug: 'world',
    nameAr: 'العالم',
    nameEn: 'World',
    svgKey: 'maps/world.svg',
    regions: {
      EG: { nameAr: 'مصر', nameEn: 'Egypt' },
      FR: { nameAr: 'فرنسا', nameEn: 'France' },
      BR: { nameAr: 'البرازيل', nameEn: 'Brazil' },
      JP: { nameAr: 'اليابان', nameEn: 'Japan' },
      PS: { nameAr: 'فلسطين', nameEn: 'Palestine' },
    },
  },
  {
    id: 'map-arab-world',
    slug: 'arab-world',
    nameAr: 'العالم العربي',
    nameEn: 'Arab World',
    svgKey: 'maps/arab-world.svg',
    regions: {
      EG: { nameAr: 'مصر', nameEn: 'Egypt' },
      SA: { nameAr: 'السعودية', nameEn: 'Saudi Arabia' },
      MA: { nameAr: 'المغرب', nameEn: 'Morocco' },
      IQ: { nameAr: 'العراق', nameEn: 'Iraq' },
      YE: { nameAr: 'اليمن', nameEn: 'Yemen' },
      TN: { nameAr: 'تونس', nameEn: 'Tunisia' },
      AE: { nameAr: 'الإمارات', nameEn: 'UAE' },
      JO: { nameAr: 'الأردن', nameEn: 'Jordan' },
      PS: { nameAr: 'فلسطين', nameEn: 'Palestine' },
    },
  },
  {
    id: 'map-egypt-governorates',
    slug: 'egypt-governorates',
    nameAr: 'محافظات مصر',
    nameEn: 'Egypt governorates',
    svgKey: 'maps/egypt.svg',
    regions: {
      'EG-C': { nameAr: 'القاهرة', nameEn: 'Cairo' },
      'EG-ALX': { nameAr: 'الإسكندرية', nameEn: 'Alexandria' },
      'EG-ASN': { nameAr: 'أسوان', nameEn: 'Aswan' },
      'EG-MN': { nameAr: 'المنيا', nameEn: 'Minya' },
      'EG-SIN': { nameAr: 'شمال سيناء', nameEn: 'North Sinai' },
    },
  },
  {
    id: 'map-saudi-regions',
    slug: 'saudi-regions',
    nameAr: 'مناطق السعودية',
    nameEn: 'Saudi regions',
    svgKey: 'maps/saudi.svg',
    regions: {
      'SA-01': { nameAr: 'الرياض', nameEn: 'Riyadh' },
      'SA-02': { nameAr: 'مكة المكرمة', nameEn: 'Makkah' },
      'SA-03': { nameAr: 'المدينة المنورة', nameEn: 'Madinah' },
      'SA-04': { nameAr: 'الشرقية', nameEn: 'Eastern Province' },
    },
  },
  {
    id: 'map-africa',
    slug: 'africa',
    nameAr: 'أفريقيا',
    nameEn: 'Africa',
    svgKey: 'maps/africa.svg',
    regions: {
      NG: { nameAr: 'نيجيريا', nameEn: 'Nigeria' },
      ZA: { nameAr: 'جنوب أفريقيا', nameEn: 'South Africa' },
      KE: { nameAr: 'كينيا', nameEn: 'Kenya' },
      ET: { nameAr: 'إثيوبيا', nameEn: 'Ethiopia' },
      DZ: { nameAr: 'الجزائر', nameEn: 'Algeria' },
      EG: { nameAr: 'مصر', nameEn: 'Egypt' },
    },
  },
];

export async function seedMapAssets(prisma: PrismaClient): Promise<void> {
  for (const m of MAP_ASSETS) {
    await prisma.mapAsset.upsert({
      where: { slug: m.slug },
      update: {
        nameAr: m.nameAr,
        nameEn: m.nameEn,
        svgKey: m.svgKey,
        regions: m.regions,
      },
      create: {
        id: m.id,
        slug: m.slug,
        nameAr: m.nameAr,
        nameEn: m.nameEn,
        svgKey: m.svgKey,
        regions: m.regions,
        isBundled: true,
      },
    });
  }
  console.log(`Seeded ${MAP_ASSETS.length} map assets`);
}

export async function seedFixtureMedia(
  prisma: PrismaClient,
  ownerId: string,
): Promise<void> {
  const rows: Array<{ id: string; kind: 'IMAGE' | 'AUDIO'; mime: string }> = [];
  for (let n = 1; n <= 60; n++)
    rows.push({
      id: `fx-img-${String(n).padStart(3, '0')}`,
      kind: 'IMAGE',
      mime: 'image/jpeg',
    });
  for (let n = 1; n <= 10; n++)
    rows.push({
      id: `fx-aud-${String(n).padStart(3, '0')}`,
      kind: 'AUDIO',
      mime: 'audio/mpeg',
    });
  for (const r of rows) {
    await prisma.mediaAsset.upsert({
      where: { id: r.id },
      update: {},
      create: {
        id: r.id,
        ownerId,
        kind: r.kind,
        s3Key: `fixtures/${r.id}.${r.kind === 'IMAGE' ? 'jpg' : 'mp3'}`,
        mime: r.mime,
        bytes: 1024,
        width: r.kind === 'IMAGE' ? 1200 : null,
        height: r.kind === 'IMAGE' ? 800 : null,
        durationMs: r.kind === 'AUDIO' ? 8000 : null,
        status: 'READY',
        variants:
          r.kind === 'IMAGE'
            ? {
                '1600': `fixtures/${r.id}.jpg`,
                '800': `fixtures/${r.id}.jpg`,
                thumb: `fixtures/${r.id}.jpg`,
              }
            : { aac: `fixtures/${r.id}.m4a` },
      },
    });
  }
  console.log(`Seeded ${rows.length} fixture media assets`);
}

/**
 * The fixture rows above point at `fixtures/*` keys that no upload ever wrote, so
 * with the local-disk driver every fixture image and clip 404s. This writes a
 * labelled placeholder for each (missing files only). S3 setups are skipped.
 */
export async function writeFixtureMediaFiles(): Promise<void> {
  const driver = process.env.MEDIA_DRIVER || 'auto';
  if (driver === 's3' || (driver === 'auto' && process.env.S3_BUCKET)) return;
  const dir = resolve(process.env.LOCAL_MEDIA_DIR || '.data/media', 'fixtures');
  await mkdir(dir, { recursive: true });

  let images = 0;
  for (let n = 1; n <= 60; n++) {
    const id = `fx-img-${String(n).padStart(3, '0')}`;
    const file = resolve(dir, `${id}.jpg`);
    if (existsSync(file)) continue;
    const hue = (n * 47) % 360;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="hsl(${hue},55%,42%)"/>
    <stop offset="1" stop-color="hsl(${(hue + 40) % 360},60%,28%)"/>
  </linearGradient></defs>
  <rect width="1200" height="800" fill="url(#g)"/>
  <circle cx="860" cy="250" r="90" fill="hsl(45,90%,70%)" opacity="0.85"/>
  <path d="M0 800 L330 430 L560 640 L760 480 L1200 800 Z" fill="#fff" opacity="0.18"/>
  <text x="600" y="430" font-family="Helvetica, Arial, sans-serif" font-size="150"
    font-weight="700" fill="#fff" text-anchor="middle">#${n}</text>
  <text x="600" y="520" font-family="Helvetica, Arial, sans-serif" font-size="44"
    fill="#fff" opacity="0.8" text-anchor="middle">${id}</text>
</svg>`;
    await sharp(Buffer.from(svg)).jpeg({ quality: 80 }).toFile(file);
    images++;
  }

  let clips = 0;
  audio: for (let n = 1; n <= 10; n++) {
    const id = `fx-aud-${String(n).padStart(3, '0')}`;
    for (const ext of ['mp3', 'm4a']) {
      const file = resolve(dir, `${id}.${ext}`);
      if (existsSync(file)) continue;
      try {
        execFileSync(
          'ffmpeg',
          [
            '-v',
            'error',
            '-y',
            '-f',
            'lavfi',
            '-i',
            `sine=frequency=${220 + n * 55}:duration=8`,
            '-ac',
            '1',
            file,
          ],
          { stdio: 'ignore' },
        );
        clips++;
      } catch {
        console.warn('ffmpeg unavailable: fixture audio left missing');
        break audio;
      }
    }
  }
  console.log(
    `Wrote ${images} fixture images and ${clips} fixture clips to ${dir}`,
  );
}
