import type { Item, QuizDocument } from '../quiz/quiz-document';
import type { CatalogEntry, PolicyKept } from './catalog';
import {
  ADMIN_KEPT_WHY,
  addedMediaId,
  applyQuestionEdits,
  chooseSeedEntry,
  editOfRow,
  fromStoredItem,
  keptWithEdits,
  mediaIdsOf,
  newQuestionIds,
  toStoredItem,
} from './question-edits';

const mcq = (id: string, text: string, mediaId?: string): Item => ({
  id,
  prompt: mediaId ? { kind: 'image', mediaId, text } : { kind: 'text', text },
  input: {
    kind: 'mcq',
    options: [
      { id: `${id}a`, text: 'A' },
      { id: `${id}b`, text: 'B' },
    ],
    correctOptionId: `${id}a`,
  },
  difficulty: 'EASY',
});

function entry(opts: { cover?: string } = {}): CatalogEntry {
  const doc: QuizDocument = {
    version: 1,
    format: 'MULTIPLE_CHOICE',
    settings: { defaultInput: 'mcq', allowedInputs: ['mcq'] },
    items: [
      mcq('q1', 'One?'),
      mcq('q2', 'Flag?', 'p1'),
      mcq('q3', 'Three?'),
      mcq('q4', 'Map?', 'p2'),
    ],
    media: [
      { id: 'p1', assetId: 'cat-commons-aaa', kind: 'image' },
      { id: 'p2', assetId: 'cat-commons-bbb', kind: 'image' },
    ],
  };
  return {
    slug: 'topic-test',
    file: {
      title: 'Test',
      lang: 'ar-EG',
      format: 'MULTIPLE_CHOICE',
      category: 'general',
      difficulty: 'MEDIUM',
      status: 'LAB',
      drawCount: 10,
      ...(opts.cover && { cover: opts.cover }),
      doc,
    },
    media: [
      { id: 'flag-x', source: 's', license: 'pd', commons: 'File:x.svg' },
      { id: 'map-y', source: 's', license: 'pd', commons: 'File:y.svg' },
    ],
    doc,
    tags: ['topic', 'catalog:topic-test'],
  };
}

describe('question edits', () => {
  it('names pictures by asset id in a row, and back by the document', () => {
    const e = entry();
    const stored = toStoredItem(e.doc.items[1], e.doc);
    expect(mediaIdsOf(stored)).toEqual(['cat-commons-aaa']);
    expect(fromStoredItem(stored, e.doc)).toEqual(e.doc.items[1]);
    const gone = { ...e.doc, media: [e.doc.media![1]] };
    expect(fromStoredItem(stored, gone)).toBeNull();
    expect(fromStoredItem(null, e.doc)).toBeNull();
    expect(fromStoredItem([1], e.doc)).toBeNull();
  });

  it('leaves an entry with no edits as it is', () => {
    const e = entry();
    expect(applyQuestionEdits(e, [])).toEqual({ entry: e, stale: [] });
  });

  it('removes and rewrites questions in place, by id', () => {
    const e = entry();
    const rewritten = {
      ...mcq('other-id', 'One, better?'),
      difficulty: 'HARD' as const,
    };
    const { entry: out, stale } = applyQuestionEdits(e, [
      { itemId: 'q3', removed: true },
      { itemId: 'q1', removed: false, item: rewritten },
    ]);
    expect(stale).toEqual([]);
    expect(out.doc.items.map((i) => i.id)).toEqual(['q1', 'q2', 'q4']);
    expect(out.doc.items[0]).toMatchObject({
      id: 'q1',
      prompt: { text: 'One, better?' },
      difficulty: 'HARD',
    });
    expect(out.doc.media).toEqual(e.doc.media);
    expect(e.doc.items).toHaveLength(4);
  });

  it('drops the pictures only a removed question showed, with their records', () => {
    const e = entry();
    const { entry: out } = applyQuestionEdits(e, [
      { itemId: 'q2', removed: true },
    ]);
    expect(out.doc.media).toEqual([e.doc.media![1]]);
    expect(out.media.map((m) => m.id)).toEqual(['map-y']);
    const both = applyQuestionEdits(e, [
      { itemId: 'q2', removed: true },
      { itemId: 'q4', removed: true },
    ]);
    expect(both.entry.doc.media).toBeUndefined();
    expect(both.entry.media).toEqual([]);
  });

  it('keeps the cover picture and a picture another question still shows', () => {
    const cover = applyQuestionEdits(entry({ cover: 'flag-x' }), [
      { itemId: 'q2', removed: true },
    ]);
    expect(cover.entry.doc.media?.map((m) => m.id)).toEqual(['p1', 'p2']);
    const e = entry();
    e.doc.items.push(mcq('q5', 'Flag again?', 'p1'));
    const shared = applyQuestionEdits(e, [{ itemId: 'q2', removed: true }]);
    expect(shared.entry.doc.media?.map((m) => m.id)).toEqual(['p1', 'p2']);
  });

  it('names changes with nothing left to change', () => {
    const e = entry();
    const moved = toStoredItem(e.doc.items[1], {
      ...e.doc,
      media: [{ id: 'p1', assetId: 'cat-commons-zzz', kind: 'image' }],
    });
    const { entry: out, stale } = applyQuestionEdits(e, [
      { itemId: 'gone', removed: true },
      { itemId: 'q2', removed: false, item: moved },
    ]);
    expect(stale.sort()).toEqual(['gone', 'q2']);
    expect(out.doc.items[1]).toEqual(e.doc.items[1]);
  });

  it('adds what admins let stand to what readers kept', () => {
    const kept: PolicyKept[string] = {
      q1: { hits: ['a:x'], why: 'a place' },
    };
    expect(
      keptWithEdits(kept, [
        { itemId: 'q1', removed: false, policyKept: ['a:x', 'b:y'] },
        { itemId: 'q2', removed: false, policyKept: ['c:z'] },
        { itemId: 'q3', removed: true, policyKept: ['d:w'] },
        { itemId: 'q4', removed: false },
      ]),
    ).toEqual({
      q1: { hits: ['a:x', 'b:y'], why: 'a place' },
      q2: { hits: ['c:z'], why: ADMIN_KEPT_WHY },
    });
    expect(keptWithEdits(undefined, [])).toEqual({});
  });

  describe('a question put here from another quiz', () => {
    const added = (itemId: string, text: string, assetId?: string) => ({
      itemId,
      removed: false,
      added: true,
      item: mcq('elsewhere', text, assetId),
    });

    it('follows the files’ questions under its own id, in the order of the ids', () => {
      const { entry: out, stale } = applyQuestionEdits(entry(), [
        added('a2', 'Second?'),
        added('a1', 'First?'),
      ]);
      expect(stale).toEqual([]);
      expect(out.doc.items.map((i) => i.id)).toEqual([
        'q1',
        'q2',
        'q3',
        'q4',
        'a1',
        'a2',
      ]);
      expect(out.doc.items[4].prompt.text).toBe('First?');
      // Rows read in another order build the same document.
      expect(
        applyQuestionEdits(entry(), [
          added('a1', 'First?'),
          added('a2', 'Second?'),
        ]).entry.doc,
      ).toEqual(out.doc);
    });

    it('names a picture of the files as they do, and any other by its asset', () => {
      const e = entry();
      const { entry: out } = applyQuestionEdits(e, [
        added('a1', 'Same flag?', 'cat-commons-aaa'),
        added('a2', 'New one?', 'asset-new'),
        added('a3', 'New one again?', 'asset-new'),
      ]);
      const [a1, a2, a3] = out.doc.items.slice(4);
      expect(a1.prompt.mediaId).toBe('p1');
      expect(a2.prompt.mediaId).toBe(addedMediaId('asset-new'));
      expect(a3.prompt.mediaId).toBe(a2.prompt.mediaId);
      expect(out.doc.media).toEqual([
        ...e.doc.media!,
        { id: addedMediaId('asset-new'), assetId: 'asset-new', kind: 'image' },
      ]);
      // media.json is the files': the asset is seeded with the quiz it came from.
      expect(out.media).toEqual(e.media);
      // Read back as a row keeps it.
      expect(mediaIdsOf(toStoredItem(a2, out.doc))).toEqual(['asset-new']);
    });

    it('keeps a picture of the files that only it still shows', () => {
      const { entry: out } = applyQuestionEdits(entry(), [
        { itemId: 'q2', removed: true },
        added('a1', 'The flag again?', 'cat-commons-aaa'),
      ]);
      expect(out.doc.items.map((i) => i.id)).toEqual(['q1', 'q3', 'q4', 'a1']);
      expect(out.doc.media!.map((m) => m.id)).toEqual(['p1', 'p2']);
      expect(out.media.map((m) => m.id)).toEqual(['flag-x', 'map-y']);
    });

    it('is set aside when the files take its id, or its row holds no question', () => {
      const { entry: out, stale } = applyQuestionEdits(entry(), [
        added('q3', 'Mine?'),
        { itemId: 'a9', removed: false, added: true, item: null },
      ]);
      expect(stale).toEqual(['a9', 'q3']);
      expect(out.doc.items.map((i) => i.id)).toEqual(['q1', 'q2', 'q3', 'q4']);
      expect(out.doc.items[2].prompt.text).toBe('Three?');
    });

    it('is read from its row with its flag', () => {
      expect(
        editOfRow({
          itemId: 'a1',
          removed: false,
          added: true,
          item: { id: 'x' },
          policyKept: ['k'],
        }),
      ).toEqual({
        itemId: 'a1',
        removed: false,
        added: true,
        item: { id: 'x' },
        policyKept: ['k'],
      });
    });

    it('gets an id no question has, later ones sorting after earlier ones', () => {
      const first = newQuestionIds(3, new Set(), 1_000_000, () => 'ffff');
      expect(first).toHaveLength(3);
      expect(new Set(first).size).toBe(3);
      expect([...first].sort()).toEqual(first);
      for (const id of first) expect(id).toMatch(/^[a-z0-9]{1,40}$/);
      const later = newQuestionIds(1, new Set(first), 1_000_001, () => '0000');
      expect(later[0] > first[2]).toBe(true);
      // An id already taken is drawn again.
      let n = 0;
      const drawn = newQuestionIds(1, new Set([first[0]]), 1_000_000, () =>
        n++ ? 'aaaa' : 'ffff',
      );
      expect(drawn).toEqual([first[0].replace(/ffff$/, 'aaaa')]);
      expect(newQuestionIds(2, new Set())).toHaveLength(2);
    });

    it('is set aside by the seed when the files now ask the same question', () => {
      const twin = (e: CatalogEntry) =>
        e.doc.items.some((i) => i.id === 'a1')
          ? ['topic-test: item a1 asks the same question as q1']
          : [];
      const choice = chooseSeedEntry(
        entry(),
        [{ itemId: 'q3', removed: true }, added('a1', 'One?')],
        undefined,
        twin,
      );
      expect(choice.problems).toEqual([]);
      expect(choice.applied).toEqual([{ itemId: 'q3', removed: true }]);
      expect(choice.entry.doc.items.map((i) => i.id)).toEqual([
        'q1',
        'q2',
        'q4',
      ]);
      expect(choice.notes[0]).toContain('admin edits set aside');
    });
  });

  describe('what the seed publishes', () => {
    const removeQ3 = { itemId: 'q3', removed: true };
    const editQ1 = {
      itemId: 'q1',
      removed: false,
      item: mcq('q1', 'Edited?'),
      policyKept: ['k:t'],
    };
    const ids = (e: CatalogEntry) => e.doc.items.map((i) => i.id);

    it('the files alone when no admin changed them', () => {
      const check = jest.fn(() => ['broken']);
      const choice = chooseSeedEntry(entry(), [], undefined, check);
      expect(choice).toMatchObject({ problems: ['broken'], notes: [] });
      expect(check).toHaveBeenCalledWith(choice.entry, {});
    });

    it('every change when the result passes', () => {
      const check = jest.fn(
        (_e: CatalogEntry, _kept: PolicyKept[string]): string[] => [],
      );
      const choice = chooseSeedEntry(
        entry(),
        [removeQ3, editQ1, { itemId: 'gone', removed: true }],
        undefined,
        check,
      );
      expect(ids(choice.entry)).toEqual(['q1', 'q2', 'q4']);
      expect(choice.applied).toHaveLength(3);
      expect(choice.problems).toEqual([]);
      expect(choice.notes).toEqual([
        'topic-test: the admin change to gone has no question to change',
      ]);
      expect(check.mock.calls[0][1]).toEqual({
        q1: { hits: ['k:t'], why: ADMIN_KEPT_WHY },
      });
    });

    it('the files and their own problems when the files are broken', () => {
      const check = jest.fn(() => ['bad']);
      const choice = chooseSeedEntry(entry(), [removeQ3], undefined, check);
      expect(ids(choice.entry)).toEqual(['q1', 'q2', 'q3', 'q4']);
      expect(choice.problems).toEqual(['bad']);
    });

    const editQ2 = {
      itemId: 'q2',
      removed: false,
      item: toStoredItem({ ...entry().doc.items[1], hint: 'h' }, entry().doc),
    };

    it('the other changes when the problems name the edit that no longer fits', () => {
      const check = jest.fn((e: CatalogEntry) =>
        e.doc.items.some((i) => i.prompt.text === 'Edited?')
          ? ['item q12 asks the same question as q1']
          : [],
      );
      const choice = chooseSeedEntry(
        entry(),
        [removeQ3, editQ1, editQ2],
        undefined,
        check,
      );
      expect(ids(choice.entry)).toEqual(['q1', 'q2', 'q4']);
      expect(choice.entry.doc.items[0].prompt.text).toBe('One?');
      expect(choice.entry.doc.items[1].hint).toBe('h');
      expect(choice.applied).toEqual([removeQ3, editQ2]);
      expect(choice.problems).toEqual([]);
      expect(choice.notes).toEqual([
        expect.stringContaining(
          'admin edits set aside, they no longer fit the files (q1)',
        ),
      ]);
    });

    it('only the removals when no named edit explains the problem', () => {
      const check = jest.fn((e: CatalogEntry) =>
        e.doc.items.some((i) => !!i.hint || i.prompt.text === 'Edited?')
          ? ['too few HARD']
          : [],
      );
      const choice = chooseSeedEntry(
        entry(),
        [removeQ3, editQ1, editQ2],
        undefined,
        check,
      );
      expect(ids(choice.entry)).toEqual(['q1', 'q2', 'q4']);
      expect(choice.entry.doc.items[0].prompt.text).toBe('One?');
      expect(choice.applied).toEqual([removeQ3]);
      expect(choice.notes[0]).toContain('(q1, q2)');
    });

    it('only the removals when setting the named edit aside is not enough', () => {
      const check = jest.fn((e: CatalogEntry) =>
        e.doc.items.some((i) => !!i.hint)
          ? ['too few HARD']
          : e.doc.items.some((i) => i.prompt.text === 'Edited?')
            ? ['item q1 reads badly']
            : [],
      );
      const choice = chooseSeedEntry(
        entry(),
        [removeQ3, editQ1, editQ2],
        undefined,
        check,
      );
      expect(choice.applied).toEqual([removeQ3]);
    });

    it('nothing when even the removals no longer fit', () => {
      const check = jest.fn((e: CatalogEntry) =>
        e.doc.items.length < 4 ? ['too few EASY'] : [],
      );
      const choice = chooseSeedEntry(entry(), [removeQ3], undefined, check);
      expect(choice.problems).toEqual([
        'topic-test: the admin changes no longer fit the files; the database keeps its version: too few EASY',
      ]);
    });
  });
});
