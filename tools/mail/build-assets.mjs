// Rebuilds the pictures the emails show (site/mail/): one banner per mood of Nour, and the mark.
//   node tools/mail/build-assets.mjs            every banner
//   node tools/mail/build-assets.mjs wow sad    only these
// A banner is a GIF, the one moving picture every mail app plays, drawn from the same Lottie
// files as the landing page (site/cat). Needs Chrome (CHROME=/path/to/chrome) and ffmpeg.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '../../site');
const OUT = join(SITE, 'mail');

/** The banner in CSS pixels; the card shows it at up to 520 wide, a phone at about 340. */
const WIDTH = 600;
const HEIGHT = 264;
/** One frame of the GIF, in milliseconds (GIF counts in hundredths of a second). */
const STEP_MS = 60;
const COLUMNS = 6;

/**
 * Where Nour stands in each banner. The animations are drawn on canvases of different sizes,
 * so each gets its own height and offsets (CSS pixels) to land on the hill at the same size.
 * `hold` keeps the last frame for that many seconds before the loop starts again.
 */
const SCENES = {
  wow: { height: 236, bottom: 2, x: 6, hold: 1.4 },
  celebrate: { height: 232, bottom: 4, x: 0, hold: 0 },
  idle: { height: 216, bottom: 6, x: 8, hold: 0 },
  happy: { height: 322, bottom: -6, x: 0, hold: 1.4 },
  oops: { height: 300, bottom: -44, x: 0, hold: 0 },
  sad: { height: 226, bottom: 2, x: 0, hold: 0.4 },
  cheer: { height: 312, bottom: -22, x: 0, hold: 0.4 },
};

const CHROME = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].find((path) => path && existsSync(path));
if (!CHROME) {
  console.error('Chrome not found: set CHROME=/path/to/chrome');
  process.exit(1);
}

const LATTICE =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='96' height='96' fill='none' stroke='%23FFF6E5' stroke-opacity='.13'%3E%3Cpath d='M20 20h56v56H20zM48 8.4 87.6 48 48 87.6 8.4 48zM48 0v8.4M48 87.6V96M0 48h8.4M87.6 48H96'/%3E%3C/svg%3E";

const PANE = `position: relative; width: ${WIDTH}px; height: ${HEIGHT}px; overflow: hidden;`;

/** What stands still: the landing page's night pane, a lantern glow and a cream hill. */
const BACKDROP = `<!doctype html><meta charset="utf-8">
<style>
html, body { margin: 0; }
.pane { ${PANE} background: linear-gradient(165deg, #135C55, #0B3B36); }
.pane::before { content: ''; position: absolute; inset: 0; background: url("${LATTICE}"); -webkit-mask-image: linear-gradient(200deg, #000, rgba(0, 0, 0, .3) 75%); }
.glow { position: absolute; left: 50%; bottom: -150px; width: 520px; height: 520px; margin-left: -260px; border-radius: 50%; background: radial-gradient(closest-side, rgba(237, 164, 69, .5), rgba(237, 164, 69, 0)); }
.hill { position: absolute; left: -15%; right: -15%; bottom: -212px; height: 260px; border-radius: 50%; background: #FFF6E5; }
</style>
<div class="pane"><div class="glow"></div><div class="hill"></div></div>`;

/** Every frame of one animation side by side, each in a banner-sized cell with nothing behind it. */
function sheet(mood, scene, frames) {
  const data = readFileSync(join(SITE, 'cat', `${mood}.json`), 'utf8');
  const player = readFileSync(join(SITE, 'vendor/lottie_light.min.js'), 'utf8');
  return `<!doctype html><meta charset="utf-8">
<style>
html, body { margin: 0; background: transparent; }
#sheet { display: grid; grid-template-columns: repeat(${COLUMNS}, ${WIDTH}px); }
.pane { ${PANE} }
.cat { position: absolute; left: 50%; bottom: ${scene.bottom}px; height: ${scene.height}px; transform: translateX(calc(-50% + ${scene.x}px)); }
.cat svg { display: block; height: 100% !important; width: auto !important; }
</style>
<div id="sheet"></div>
<script>${player}</script>
<script>
const data = ${data};
const sheet = document.getElementById('sheet');
for (let i = 0; i < ${frames}; i++) {
  const pane = document.createElement('div');
  pane.className = 'pane';
  pane.innerHTML = '<div class="cat"></div>';
  sheet.appendChild(pane);
  const anim = lottie.loadAnimation({
    container: pane.lastChild,
    renderer: 'svg',
    loop: false,
    autoplay: false,
    animationData: JSON.parse(JSON.stringify(data)),
    rendererSettings: { preserveAspectRatio: 'xMidYMax meet' },
  });
  const frame = Math.min(data.op - data.ip - 1, (i * ${STEP_MS} * data.fr) / 1000);
  anim.goToAndStop(frame, true);
}
</script>`;
}

/** A picture of a page, with no colour of its own behind what the page draws. */
function shoot(html, width, height, work, name) {
  const page = join(work, `${name}.html`);
  const shot = join(work, `${name}.png`);
  writeFileSync(page, html);
  execFileSync(
    CHROME,
    [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      '--default-background-color=00000000',
      `--window-size=${width},${height}`,
      '--virtual-time-budget=20000',
      `--screenshot=${shot}`,
      `file://${page}`,
    ],
    { stdio: 'pipe' },
  );
  return shot;
}

async function banner(mood) {
  const scene = SCENES[mood];
  const { fr, ip, op } = JSON.parse(readFileSync(join(SITE, 'cat', `${mood}.json`), 'utf8'));
  const frames = Math.floor((((op - ip) / fr) * 1000) / STEP_MS);
  const rows = Math.ceil(frames / COLUMNS);
  const work = mkdtempSync(join(tmpdir(), `lamma-mail-${mood}-`));
  try {
    // Chrome dithers a gradient differently at every place on the page, so the backdrop is
    // drawn once and laid under every frame: what does not move is then the same in each,
    // and the GIF stores only what Nour changes.
    const backdrop = await sharp(shoot(BACKDROP, WIDTH, HEIGHT, work, 'backdrop')).png().toBuffer();
    const shot = shoot(sheet(mood, scene, frames), COLUMNS * WIDTH, rows * HEIGHT, work, 'sheet');
    const held = Math.round((scene.hold * 1000) / STEP_MS);
    for (let i = 0; i < frames + held; i++) {
      const cell = Math.min(i, frames - 1);
      const nour = await sharp(shot)
        .extract({ left: (cell % COLUMNS) * WIDTH, top: Math.floor(cell / COLUMNS) * HEIGHT, width: WIDTH, height: HEIGHT })
        .png()
        .toBuffer();
      await sharp(backdrop)
        .composite([{ input: nour }])
        .png()
        .toFile(join(work, `f${String(i).padStart(4, '0')}.png`));
    }
    const out = join(OUT, `nour-${mood}.gif`);
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-loglevel',
        'error',
        '-framerate',
        `1000/${STEP_MS}`,
        '-i',
        join(work, 'f%04d.png'),
        '-filter_complex',
        // One palette for the whole clip; an ordered dither keeps the night sky's gradient
        // still between frames, so only Nour's rectangle is stored after the first one.
        '[0:v]split[a][b];[a]palettegen=max_colors=160:stats_mode=full[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle',
        '-loop',
        '0',
        out,
      ],
      { stdio: 'inherit' },
    );
    console.log(`${`nour-${mood}.gif`.padEnd(20)} ${frames + held} frames  ${(statSync(out).size / 1024).toFixed(0)} KB`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

mkdirSync(OUT, { recursive: true });
const asked = process.argv.slice(2);
const unknown = asked.filter((mood) => !SCENES[mood]);
if (unknown.length) {
  console.error(`no such banner: ${unknown.join(', ')} (have ${Object.keys(SCENES).join(', ')})`);
  process.exit(1);
}
for (const mood of asked.length ? asked : Object.keys(SCENES)) await banner(mood);

// PNG, not the landing page's WebP: Outlook and older Apple Mail show no WebP.
await sharp(join(SITE, 'img/mark.webp')).resize({ width: 144 }).png().toFile(join(OUT, 'mark.png'));
console.log('site/mail rebuilt');
