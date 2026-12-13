import { readFileSync } from 'fs';
import { dirname, resolve } from 'path';
import ts from 'typescript';
import { Script } from 'vm';
import { BankOwners, registerBankOwner } from './bank-ownership';

interface Question {
  id: string;
  slug: string;
  q: string;
  right: string;
  level?: 'EASY' | 'MEDIUM' | 'HARD';
  picture?: { subject: string };
}
interface Manifest {
  topics: { slug: string; into?: string; exclude?: Record<string, string> }[];
}

// Exercise the tool's real matching and ordering, replacing only disk inputs.
// No bank files or checker outputs are read or written by this fixture.
function dedupe(): {
  parse: (argv: string[]) => {
    command: string;
    slugs: string[];
    options: Record<string, string>;
  };
  filter: (
    manifest: Manifest,
    questions: Question[],
    owners: BankOwners,
  ) => Map<string, Question[]>;
  ship: (
    slug: string,
    kept: Question[],
    owners: BankOwners,
    perLevel: number,
    noNewPictures?: boolean,
  ) => Question[];
} {
  const file = resolve(__dirname, '../../tools/content/build-bank.ts');
  const source = readFileSync(file, 'utf8');
  const main = /\nmain\(\)\.catch\(\(err\) => \{[\s\S]*?\n\}\);\s*$/;
  if (!main.test(source))
    throw new Error('Could not isolate bank tool functions');
  const compiled = ts.transpileModule(source.replace(main, ''), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2021,
      esModuleInterop: true,
    },
  }).outputText;
  const fixture = { exports: {} };
  const run = new Script(
    compiled +
      `
    module.exports = { parse: parseArgs, ship: shipList, filter: (manifest, questions, owners) => {
      loadRaw = slug => ({ questions: questions.filter(q => q.slug === slug), badFiles: [] });
      shipped = () => ({ ids: owners, files: new Map(), media: new Map() });
      loadRepeatPairs = () => [];
      return loadAll(manifest).bySlug;
    }};
  `,
  );
  run.runInNewContext({
    require: (id: string) =>
      jest.requireActual(id.startsWith('.') ? resolve(dirname(file), id) : id),
    module: fixture,
    exports: fixture.exports,
    __dirname: dirname(file),
    __filename: file,
    process,
    Buffer,
    console,
  });
  return fixture.exports as ReturnType<typeof dedupe>;
}

describe('shipped questions in the bank repeat filter', () => {
  const before = 'topic-before';
  const after = 'topic-after';
  const statue: Question = {
    id: 'q-statue',
    slug: before,
    q: 'تمثال فرديناند ديليسبس اتشال من على قاعدته عند مدخل قناة السويس في بورسعيد سنة كام؟',
    right: '1956',
  };
  const landing: Question = {
    id: 'q-landing',
    slug: after,
    q: 'القوات البريطانية والفرنسية نزلت في أنهي مدينة على القناة سنة 1956؟',
    right: 'بورسعيد',
  };
  const manifest: Manifest = { topics: [{ slug: before }, { slug: after }] };
  let filter: ReturnType<typeof dedupe>['filter'];
  let ship: ReturnType<typeof dedupe>['ship'];
  let parse: ReturnType<typeof dedupe>['parse'];
  let owners: BankOwners;

  beforeAll(() => {
    ({ filter, ship, parse } = dedupe());
  });
  beforeEach(() => {
    owners = new Map();
    registerBankOwner(owners, statue.id, before);
    registerBankOwner(owners, landing.id, after);
  });

  it('retains two published questions about distinct events sharing a city and year', () => {
    const result = filter(manifest, [statue, landing], owners);
    expect(result.get(before)).toEqual([statue]);
    expect(result.get(after)).toEqual([landing]);
  });

  it('continues to filter a fresh mirrored candidate with the same matching rule', () => {
    owners.delete(landing.id);
    expect(filter(manifest, [statue, landing], owners).get(after)).toEqual([]);
  });

  it('honors an explicit bank exclusion for a confirmed published repeat', () => {
    const duplicate = { ...statue, id: landing.id, slug: after };
    const scoped = {
      topics: [
        { slug: before },
        { slug: after, exclude: { [duplicate.id]: 'same fact' } },
      ],
    };
    expect(filter(manifest, [statue, duplicate], owners).get(after)).toEqual([
      duplicate,
    ]);
    expect(filter(scoped, [statue, duplicate], owners).get(after)).toEqual([]);
  });

  it('protects a published question loaded from a folded source', () => {
    const folded = { ...landing, slug: 'topic-folded' };
    const group = {
      topics: [...manifest.topics, { slug: folded.slug, into: after }],
    };
    expect(filter(group, [statue, folded], owners).get(folded.slug)).toEqual([
      folded,
    ]);
  });

  it('never keeps the same ID twice within one published bank', () => {
    const result = filter(manifest, [statue, { ...statue }], owners);
    expect(result.get(before)).toHaveLength(1);
  });

  it('does not let a new copy in another bank inherit shipped ownership', () => {
    const copy = { ...statue, slug: after };
    const result = filter(manifest, [copy, statue], owners);
    expect(result.get(before)).toEqual([statue]);
    expect(result.get(after)).toEqual([]);
  });

  it('can refill from checked text while keeping every existing picture', () => {
    const existing = {
      ...statue,
      level: 'EASY' as const,
      picture: { subject: 'existing' },
    };
    const freshPicture = { ...existing, id: 'a-picture' };
    const freshText = { ...landing, slug: before, level: 'EASY' as const };
    const candidates = [existing, freshPicture, freshText];
    const enoughText = Array.from({ length: 8 }, (_, n) => ({
      ...freshText,
      id: 'z-text-' + n,
    }));
    const selected = ship(
      before,
      [...candidates, ...enoughText],
      owners,
      10,
      true,
    );
    expect(selected).toHaveLength(10);
    expect(selected).toContainEqual(existing);
    expect(selected).not.toContainEqual(freshPicture);
    expect(selected).toContainEqual(freshText);
    expect(candidates).toContainEqual(freshPicture);
  });

  it('retains explicit bank scoping when the picture flag precedes a slug', () => {
    expect(parse(['assemble', '--no-new-pictures', before])).toEqual({
      command: 'assemble',
      slugs: [before],
      options: { 'no-new-pictures': 'true' },
    });
  });

  it('keeps the default picture selection when no deferral is requested', () => {
    const fresh = { ...statue, level: 'EASY' as const };
    const picture = { ...fresh, id: 'a-picture', picture: { subject: 'new' } };
    const candidates = [
      picture,
      ...Array.from({ length: 9 }, (_, n) => ({ ...fresh, id: 'text-' + n })),
    ];
    expect(ship(before, candidates, new Map(), 10)).toContainEqual(picture);
  });
});
