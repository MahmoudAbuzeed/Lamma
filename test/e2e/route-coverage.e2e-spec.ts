import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { createTestApp, TestApp } from '../kit/app';
import { buildOpenApi } from '../../src/main';

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

/** `export const COVERS = ['GET /quizzes/{id}', ...]` from every e2e file, read as text. */
function declaredCoverage(): Map<string, string[]> {
  const dir = __dirname;
  const out = new Map<string, string[]>();
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.e2e-spec.ts'))) {
    const src = readFileSync(join(dir, f), 'utf8');
    const m = /export const COVERS\s*(?::[^=]+)?=\s*\[([\s\S]*?)\]/.exec(src);
    if (!m) continue;
    for (const [, route] of m[1].matchAll(/['"`]([^'"`]+)['"`]/g)) {
      const key = route.trim().replace(/\s+/, ' ');
      out.set(key, [...(out.get(key) ?? []), f]);
    }
  }
  return out;
}

/** Every route Express actually serves under /api, documented or not. */
function servedRoutes(t: TestApp): string[] {
  const instance = t.app.getHttpAdapter().getInstance() as {
    router?: { stack: any[] };
    _router?: { stack: any[] };
  };
  const stack = (instance.router ?? instance._router)?.stack ?? [];
  const routes: string[] = [];
  for (const layer of stack) {
    const r = layer.route as
      { path: string; methods: Record<string, boolean> } | undefined;
    if (!r || typeof r.path !== 'string' || !r.path.startsWith('/api'))
      continue;
    if (r.path.startsWith('/api/docs')) continue;
    const path = toOpenApiPath(r.path);
    for (const m of METHODS) {
      if (!r.methods[m]) continue;
      // Catch-all layers Nest mounts for global middleware, not endpoints.
      if (path === '/{*path}' || (path === '/' && m !== 'get')) continue;
      routes.push(`${m.toUpperCase()} ${path}`);
    }
  }
  return routes;
}

function toOpenApiPath(expressPath: string): string {
  const p = expressPath
    .replace(/^\/api/, '')
    .replace(/:([A-Za-z0-9_]+)/g, '{$1}')
    .replace(/(^|\/)\*([A-Za-z0-9_]+)/g, '$1{*$2}')
    .replace(/\/$/, '');
  return p === '' ? '/' : p;
}

describe('route coverage', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  it('every documented and served route is declared by an e2e file', () => {
    const doc = buildOpenApi(t.app, 'http://127.0.0.1');
    const documented: string[] = [];
    for (const [path, item] of Object.entries(doc.paths)) {
      for (const m of METHODS)
        if ((item as Record<string, unknown>)[m])
          documented.push(`${m.toUpperCase()} ${toOpenApiPath(path)}`);
    }
    const all = [...new Set([...documented, ...servedRoutes(t)])].sort();
    const covered = declaredCoverage();
    const missing = all.filter((r) => !covered.has(r));
    expect(missing).toEqual([]);
  });

  it('no e2e file declares a route that does not exist', () => {
    const doc = buildOpenApi(t.app, 'http://127.0.0.1');
    const known = new Set(servedRoutes(t));
    for (const [path, item] of Object.entries(doc.paths))
      for (const m of METHODS)
        if ((item as Record<string, unknown>)[m])
          known.add(`${m.toUpperCase()} ${toOpenApiPath(path)}`);
    const stale = [...declaredCoverage().keys()].filter((r) => !known.has(r));
    expect(stale).toEqual([]);
  });
});
