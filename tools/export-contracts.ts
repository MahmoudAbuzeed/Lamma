/**
 * Exports contracts/openapi.json from the running Nest module graph.
 * `--check` fails when the export differs from the committed file while
 * contracts/VERSION is unchanged versus git HEAD.
 */
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { execSync } from 'child_process';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { resolve } from 'path';
import { AppModule } from '../src/app.module';
import { buildOpenApi } from '../src/main';

async function main() {
  const check = process.argv.includes('--check');
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: false,
  });
  app.setGlobalPrefix('api');
  const doc = buildOpenApi(app, 'https://api.example.com');
  await app.close();

  const out = resolve(__dirname, '../contracts/openapi.json');
  const next = JSON.stringify(doc, null, 2) + '\n';

  if (!check) {
    writeFileSync(out, next);
    console.log(`wrote ${out} (${Object.keys(doc.paths).length} paths)`);
    return;
  }

  const current = existsSync(out) ? readFileSync(out, 'utf8') : '';
  if (current === next) {
    console.log('contracts: openapi.json is up to date');
    return;
  }
  let headVersion = '';
  try {
    headVersion = execSync('git show HEAD:contracts/VERSION', {
      encoding: 'utf8',
    }).trim();
  } catch {
    headVersion = '';
  }
  const version = readFileSync(
    resolve(__dirname, '../contracts/VERSION'),
    'utf8',
  ).trim();
  if (headVersion && headVersion === version) {
    console.error(
      `contracts: openapi.json changed but contracts/VERSION is still ${version}. Bump VERSION and add a CHANGELOG entry, then run npm run contracts:export.`,
    );
    process.exit(1);
  }
  console.error(
    'contracts: openapi.json is stale; run npm run contracts:export',
  );
  process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
