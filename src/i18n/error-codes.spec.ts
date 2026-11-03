import { readdirSync, readFileSync } from 'fs';
import { join, relative, resolve } from 'path';
import { errors } from './messages/errors';
import { STATUS_FALLBACK_CODES } from './errors';

const SRC = resolve(__dirname, '..');

/** Codes that appear only in validation `details` or as filter fallbacks. */
const INDIRECT_CODES = new Set<string>([
  ...Object.values(STATUS_FALLBACK_CODES),
  'VALIDATION',
  'ERROR',
  'PASSWORD_TOO_SHORT',
  'PASSWORD_NEEDS_LETTER',
  'PASSWORD_NEEDS_DIGIT',
  'AGE_CONFIRMATION_REQUIRED',
  'LOCALE_UNSUPPORTED',
]);

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (full.startsWith(join(SRC, 'i18n', 'messages'))) continue;
      out.push(...sourceFiles(full));
    } else if (
      entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.spec.ts') &&
      !entry.name.endsWith('.d.ts')
    ) {
      out.push(full);
    }
  }
  return out;
}

const USAGE_PATTERNS = [
  /\bcoded\(\s*'([A-Z][A-Z0-9_]*)'/g,
  /\bcode:\s*'([A-Z][A-Z0-9_]*)'/g,
  /\bfail\(\s*[^,()]+,\s*'([A-Z][A-Z0-9_]*)'/g,
];

/** Custom classes build a coded body themselves; their argument is a detail. */
const PLAIN_THROW =
  /new (?!AiUnavailableException|UpgradeRequiredException)\w+Exception\(\s*(['"`]|\))/g;

function lineOf(content: string, index: number): number {
  return content.slice(0, index).split('\n').length;
}

describe('error codes', () => {
  const files = sourceFiles(SRC);
  const used = new Map<string, string[]>();
  const plainThrows: string[] = [];

  for (const file of files) {
    const content = readFileSync(file, 'utf8');
    const rel = relative(SRC, file);
    for (const pattern of USAGE_PATTERNS) {
      for (const m of content.matchAll(pattern)) {
        const list = used.get(m[1]) ?? [];
        list.push(`${rel}:${lineOf(content, m.index ?? 0)}`);
        used.set(m[1], list);
      }
    }
    for (const m of content.matchAll(PLAIN_THROW)) {
      plainThrows.push(`${rel}:${lineOf(content, m.index ?? 0)}`);
    }
  }

  it('scans the source tree', () => {
    expect(files.length).toBeGreaterThan(50);
    expect(used.size).toBeGreaterThan(30);
  });

  it('has a catalogue entry for every code the source uses', () => {
    const missing = [...used.entries()]
      .filter(([code]) => !(code in errors) && !code.startsWith('HTTP_'))
      .map(([code, sites]) => `${code} (${sites.join(', ')})`);
    expect(missing).toEqual([]);
  });

  it('has no catalogue entry nothing uses', () => {
    const dead = Object.keys(errors).filter(
      (code) => !used.has(code) && !INDIRECT_CODES.has(code),
    );
    expect(dead).toEqual([]);
  });

  it('throws every exception with a coded body', () => {
    expect(plainThrows).toEqual([]);
  });
});
