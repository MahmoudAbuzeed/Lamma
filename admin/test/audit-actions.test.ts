import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { AUDIT_ACTION_GROUPS } from '../src/auditActions';

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

test('the action filter lists every audit action the API writes', () => {
  const listed = new Set(AUDIT_ACTION_GROUPS.flatMap((g) => g.actions));
  const backend = resolve('../src');
  const written = new Set<string>();
  for (const file of sources(backend)) {
    const text = readFileSync(file, 'utf8');
    if (!/audit(Service)?\.log\(/.test(text)) continue;
    for (const m of text.matchAll(/action:\s*(?:[^,\n]*\?\s*)?'([a-z_]+\.[a-z_.]+)'(?:\s*:\s*'([a-z_]+\.[a-z_.]+)')?/g)) {
      written.add(m[1]);
      if (m[2]) written.add(m[2]);
    }
  }
  assert.ok(written.size > 10, `found ${written.size} actions in ${backend}`);
  const missing = [...written].filter((a) => !listed.has(a));
  assert.deepEqual(missing, [], 'add these to src/auditActions.ts');
});
