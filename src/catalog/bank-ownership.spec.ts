import {
  assertBankIdsPreserved,
  assertUniqueBankOwners,
  bankExclusion,
  bankOwner,
  BankOwners,
  catalogBankOwners,
  ownsBankItem,
  registerBankOwner,
  shippedQuestionsFirst,
} from './bank-ownership';

describe('bank ownership', () => {
  const id = 'q9aa84d68bdc9';
  const fresh = 'topic-africa';
  const legacy = 'topic-rivers-mountains-seas';
  const manifest = { topics: [{ slug: fresh }, { slug: legacy }] };
  const owners = (): BankOwners => new Map([[id, new Set([legacy])]]);

  it('reads the legacy copy before an identical fresh ID in an earlier topic', () => {
    const questions = [
      { id, slug: fresh },
      { id, slug: legacy },
    ];
    const ordered = shippedQuestionsFirst(manifest, questions, owners());
    expect(ordered.map((q) => q.slug)).toEqual([legacy, fresh]);
    // The existing duplicate matcher retains the first occurrence of an ID.
    expect(ordered.find((q) => q.id === id)?.slug).toBe(legacy);
    expect(ownsBankItem(owners(), fresh, id)).toBe(false);
    expect(ownsBankItem(owners(), legacy, id)).toBe(true);
  });

  it('resolves folded raw questions to the bank that actually shipped them', () => {
    const child = 'topic-folded';
    const m = { topics: [...manifest.topics, { slug: child, into: legacy }] };
    expect(bankOwner(m, child)).toBe(legacy);
    expect(
      shippedQuestionsFirst(
        m,
        [
          { id, slug: fresh },
          { id, slug: child },
        ],
        owners(),
      ),
    ).toEqual([
      { id, slug: child },
      { id, slug: fresh },
    ]);
  });

  it('keeps relative order for shipped and fresh questions', () => {
    const qs = [
      { id: 'new-1', slug: fresh },
      { id, slug: legacy },
      { id: 'new-2', slug: legacy },
    ];
    expect(shippedQuestionsFirst(manifest, qs, owners())).toEqual([
      qs[1],
      qs[0],
      qs[2],
    ]);
  });

  it('records both owners and rejects unresolved catalog duplicates', () => {
    const index = owners();
    registerBankOwner(index, id, fresh);
    expect(index.get(id)).toEqual(new Set([legacy, fresh]));
    expect(() => assertUniqueBankOwners(index)).toThrow(id);
    expect(() => assertUniqueBankOwners(owners())).not.toThrow();
  });

  it('catches cross-bank collisions without treating handmade fixture IDs as bank questions', () => {
    const entries = [
      { slug: fresh, doc: { items: [{ id }] } },
      { slug: legacy, doc: { items: [{ id }] } },
    ];
    expect(() => assertUniqueBankOwners(catalogBankOwners(entries))).toThrow(
      id,
    );
    expect(() =>
      assertUniqueBankOwners(
        catalogBankOwners([
          entries[0],
          { slug: 'handmade-quiz', doc: { items: [{ id }] } },
        ]),
      ),
    ).not.toThrow();
  });

  it('limits an explicit topic exclusion to the duplicate bank', () => {
    const m = {
      topics: [
        { slug: fresh, exclude: { [id]: `Duplicate of ${legacy}` } },
        { slug: legacy },
      ],
    };
    expect(bankExclusion(m, fresh, id)).toBe(`Duplicate of ${legacy}`);
    expect(bankExclusion(m, legacy, id)).toBeUndefined();
  });

  it('inherits a parent-bank exclusion for folded source questions', () => {
    const m = {
      topics: [
        { slug: legacy, exclude: { [id]: 'duplicate' } },
        { slug: 'child', into: legacy },
        { slug: fresh },
      ],
    };
    expect(bankExclusion(m, 'child', id)).toBe('duplicate');
    expect(bankExclusion(m, fresh, id)).toBeUndefined();
  });

  it('continues applying a global exclusion to every bank', () => {
    const m = { ...manifest, exclude: { [id]: 'wrong answer' } };
    expect(bankExclusion(m, fresh, id)).toBe('wrong answer');
    expect(bankExclusion(m, legacy, id)).toBe('wrong answer');
  });

  it('stops on a missing shipped ID and permits only explicit exclusions', () => {
    expect(() =>
      assertBankIdsPreserved(manifest, owners(), legacy, new Set()),
    ).toThrow(id);
    expect(() =>
      assertBankIdsPreserved(manifest, owners(), legacy, new Set([id])),
    ).not.toThrow();
    const m = {
      topics: [{ slug: legacy, exclude: { [id]: 'documented duplicate' } }],
    };
    expect(() =>
      assertBankIdsPreserved(m, owners(), legacy, new Set()),
    ).not.toThrow();
    expect(() =>
      assertBankIdsPreserved(m, owners(), fresh, new Set()),
    ).not.toThrow();
  });

  it('rejects invalid fold destinations and cycles', () => {
    expect(() =>
      bankOwner({ topics: [{ slug: fresh, into: 'missing' }] }, fresh),
    ).toThrow('Unknown');
    expect(() =>
      bankOwner(
        {
          topics: [
            { slug: fresh, into: legacy },
            { slug: legacy, into: fresh },
          ],
        },
        fresh,
      ),
    ).toThrow('Cyclic');
  });
});
