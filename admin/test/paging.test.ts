import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendPage, removeRow, updateRow } from '../src/lib/paging';

const rows = (...ids: string[]) => ids.map((id) => ({ id, n: 0 }));

test('a page is appended without repeating rows already shown', () => {
  const next = appendPage({ items: rows('a', 'b'), cursor: 'b' }, { items: rows('b', 'c'), nextCursor: 'c' });
  assert.deepEqual(next.items.map((r) => r.id), ['a', 'b', 'c']);
  assert.equal(next.cursor, 'c');
});

test('removing the last row moves the cursor to the last row still shown', () => {
  const next = removeRow({ items: rows('a', 'b', 'c'), cursor: 'c' }, 'c');
  assert.deepEqual(next.items.map((r) => r.id), ['a', 'b']);
  assert.equal(next.cursor, 'b');
});

test('at the end of the list the cursor stays empty', () => {
  const next = removeRow({ items: rows('a', 'b'), cursor: null }, 'a');
  assert.deepEqual(next, { items: rows('b'), cursor: null });
});

test('updating a row changes only that row', () => {
  const next = updateRow({ items: rows('a', 'b'), cursor: null }, 'b', { n: 2 });
  assert.deepEqual(next.items, [{ id: 'a', n: 0 }, { id: 'b', n: 2 }]);
});
