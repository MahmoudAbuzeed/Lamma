/**
 * Media pipeline smoke test: presign → PUT → complete → poll READY → fetch variants,
 * for one generated PNG and one generated WAV clip (longer than the 15 s cap).
 *   npx ts-node -P tsconfig.seed.json tools/smoke-media.ts --base http://localhost:3100/api
 */
import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import sharp from 'sharp';

const BASE = process.argv.includes('--base')
  ? process.argv[process.argv.indexOf('--base') + 1]
  : 'http://localhost:3100/api';
type Json = Record<string, any>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function api<T = Json>(
  path: string,
  init: RequestInit = {},
  token?: string,
): Promise<T> {
  await sleep(100);
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(token && { authorization: `Bearer ${token}` }),
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  if (!res.ok)
    throw new Error(
      `${init.method ?? 'GET'} ${path} → ${res.status} ${text.slice(0, 300)}`,
    );
  return text ? (JSON.parse(text) as T) : ({} as T);
}

async function uploadAndProcess(
  token: string,
  kind: 'IMAGE' | 'AUDIO',
  mime: string,
  body: Buffer,
  complete: Json = {},
) {
  const presign = await api<Json>(
    '/media/presign',
    {
      method: 'POST',
      body: JSON.stringify({
        kind,
        mime,
        bytes: body.length,
        attribution: 'smoke',
      }),
    },
    token,
  );
  const put = await fetch(presign.uploadUrl, {
    method: presign.method,
    headers: presign.headers,
    body: new Uint8Array(body),
  });
  if (!put.ok)
    throw new Error(`PUT upload → ${put.status} ${await put.text()}`);
  let asset = await api<Json>(
    `/media/${presign.assetId}/complete`,
    { method: 'POST', body: JSON.stringify(complete) },
    token,
  );
  for (let i = 0; i < 60 && asset.status === 'PROCESSING'; i++) {
    await sleep(500);
    asset = await api<Json>(`/media/${presign.assetId}`, {}, token);
  }
  return asset;
}

async function main() {
  const session = await api<Json>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'tester1@dev.local', password: 'Passw0rd!' }),
  });
  const token = session.accessToken as string;
  let failures = 0;

  // Image: 1920x1080 PNG with a gradient.
  const png = await sharp({
    create: {
      width: 1920,
      height: 1080,
      channels: 3,
      background: { r: 200, g: 40, b: 90 },
    },
  })
    .png()
    .toBuffer();
  const img = await uploadAndProcess(token, 'IMAGE', 'image/png', png);
  const imgOk =
    img.status === 'READY' &&
    img.width === 1920 &&
    img.height === 1080 &&
    img.urls.variants['1600'] &&
    img.urls.variants['800'] &&
    img.urls.variants.thumb;
  if (!imgOk) failures += 1;
  let variantBytes = 0;
  if (imgOk) {
    const res = await fetch(img.urls.variants['800']);
    const buf = Buffer.from(await res.arrayBuffer());
    const meta = await sharp(buf).metadata();
    variantBytes = buf.length;
    if (!(res.ok && meta.format === 'webp' && meta.width === 800))
      failures += 1;
    console.log(
      `image: status=${img.status} ${img.width}x${img.height} 800.webp=${meta.width}x${meta.height} ${variantBytes}B ${res.ok && meta.format === 'webp' && meta.width === 800 ? '✓' : '✗'}`,
    );
  } else console.log(`image: ✗ ${JSON.stringify(img).slice(0, 300)}`);

  // Audio: 20 s sine WAV, trimmed to the 15 s cap starting at 2 s.
  const dir = mkdtempSync(join(tmpdir(), 'smoke-audio-'));
  try {
    const wav = join(dir, 'tone.wav');
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=20',
        '-ac',
        '1',
        '-ar',
        '16000',
        wav,
      ],
      { stdio: 'ignore' },
    );
    const audio = await uploadAndProcess(
      token,
      'AUDIO',
      'audio/wav',
      readFileSync(wav),
      { startMs: 2000 },
    );
    const audioOk =
      audio.status === 'READY' &&
      audio.durationMs >= 14_000 &&
      audio.durationMs <= 15_500 &&
      audio.urls.variants.aac;
    if (!audioOk) failures += 1;
    if (audioOk) {
      const res = await fetch(audio.urls.variants.aac);
      const buf = Buffer.from(await res.arrayBuffer());
      console.log(
        `audio: status=${audio.status} durationMs=${audio.durationMs} aac=${buf.length}B ${res.ok && buf.length > 1000 ? '✓' : '✗'}`,
      );
      if (!(res.ok && buf.length > 1000)) failures += 1;
    } else console.log(`audio: ✗ ${JSON.stringify(audio).slice(0, 300)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // Taxonomy and maps.
  const cats = await api<Json[]>('/categories');
  const maps = await api<Json[]>('/maps');
  const map = await api<Json>(`/maps/${maps[0].slug}`);
  console.log(
    `taxonomy: ${cats.length} categories, ${maps.length} maps, map '${map.slug}' has ${Object.keys(map.regions).length} regions ${cats.length === 16 && maps.length === 5 ? '✓' : '✗'}`,
  );
  if (!(cats.length === 16 && maps.length === 5)) failures += 1;

  // Preload manifest on a fixture with media.
  const list = await api<Json>('/quizzes?limit=50&format=SLIDESHOW');
  const q = await api<Json>(`/quizzes/${list.items[0].id}`, {}, token);
  const preload = q.preload as Json[];
  console.log(
    `preload: ${preload.length} entries, statuses ${[...new Set(preload.map((p) => p.status))].join(',')} ${preload.length > 0 ? '✓' : '✗'}`,
  );
  if (!preload.length) failures += 1;

  console.log(failures ? `\n${failures} failure(s)` : '\nMEDIA SMOKE PASSED');
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
