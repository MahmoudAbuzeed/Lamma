// Rebuilds the landing page's pictures and animations from the Flutter app's repo:
//   node tools/landing/build-assets.mjs ../Lamma-flutter
// Screens come from the app's store renders (`flutter test tool/store/store_screens_test.dart`
// there first). Fonts and the libraries in site/vendor are copied by hand from npm (site/README.md).
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '../../site');
const app = resolve(process.argv[2] ?? '../Lamma-flutter');
if (!existsSync(join(app, 'pubspec.yaml'))) {
  console.error(`not the Flutter app: ${app}`);
  process.exit(1);
}

const SCREENS = [
  'home',
  'blossom_home',
  'typed',
  'list',
  'map',
  'results',
  'me',
  'lobby',
  'party_answers',
  'party_judge',
  'party_scores',
  'party_stakes',
  'party_winner',
];

// Fluent 3D emoji (MIT) the page shows, by code point.
const EMOJI = [
  '1f3ac', '1f3b5', '26bd', '1f30d', '1f5fa', '1f6a9', '1f3db', '1f3fa', '1f372', '1f52c',
  '1fa90', '1f680', '1f4ac', '1f4dc', '1f9e0', '1f3c6', '1f451', '2728', '1f3ae', '1f9e9',
  '1f3af', '26a1', '1f4a3', '1f480', '1f42a', '1f3ee', '1f4da', '1f3ad', '1fa99', '2328',
  '2705', '274c', '1f947', '1f389', '1f465', '1f4af', '1f48e', '1f381',
];

const out = (...p) => {
  const file = join(SITE, ...p);
  mkdirSync(dirname(file), { recursive: true });
  return file;
};

for (const name of SCREENS) {
  const src = join(app, 'build/store/raw/iphone', `${name}.png`);
  if (!existsSync(src)) {
    console.error(`missing ${src}: run the store screens test in the app first`);
    process.exit(1);
  }
  await sharp(src).resize({ width: 660 }).webp({ quality: 82 }).toFile(out('img', `screen-${name}.webp`));
}

for (const code of EMOJI) {
  await sharp(join(app, 'assets/emoji', `${code}.png`))
    .resize({ width: 160 })
    .webp({ quality: 86 })
    .toFile(out('emoji', `${code}.webp`));
}

const mark = join(app, 'assets/images/3.0x/lamma_mark.png');
await sharp(mark).resize({ width: 256 }).webp({ quality: 90 }).toFile(out('img', 'mark.webp'));
await sharp(mark).resize({ width: 64 }).png().toFile(out('img', 'favicon.png'));
await sharp(join(app, 'assets/brand/app_icon_1024.png')).resize({ width: 180 }).png().toFile(out('img', 'icon-180.png'));

const minify = (from, to) => writeFileSync(to, JSON.stringify(JSON.parse(readFileSync(from, 'utf8'))));
for (const file of readdirSync(join(app, 'assets/lottie/cat')))
  if (file.endsWith('.json')) minify(join(app, 'assets/lottie/cat', file), out('cat', file));
copyFileSync(join(app, 'assets/lottie/cat/CREDITS.md'), out('cat', 'CREDITS.md'));
minify(join(app, 'assets/lottie/lamma_splash.json'), out('img', 'mark.json'));

console.log(`site assets rebuilt from ${app}`);
