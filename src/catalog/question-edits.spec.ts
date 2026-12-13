import type { Item, QuizDocument } from '../quiz/quiz-document';
import type { CatalogEntry, PolicyKept } from './catalog';
import {
  ADMIN_KEPT_WHY,
  applyQuestionEdits,
  chooseSeedEntry,
  fromStoredItem,
  keptWithEdits,
  mediaIdsOf,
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
