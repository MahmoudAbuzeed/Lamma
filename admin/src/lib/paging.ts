export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface PagedState<T> {
  items: T[];
  cursor: string | null;
}

/** Appends a page, skipping rows already shown (a row can move between pages while acting on the list). */
export function appendPage<T extends { id: string }>(state: PagedState<T>, page: Page<T>): PagedState<T> {
  const seen = new Set(state.items.map((i) => i.id));
  return {
    items: [...state.items, ...page.items.filter((i) => !seen.has(i.id))],
    cursor: page.nextCursor,
  };
}

/**
 * Drops a row that no longer belongs to the list. The server's cursor is the id of the last row
 * shown, and acting on a row can change the field the list is ordered by (the review queue sorts
 * on updatedAt), so the cursor moves to the last row that is still shown.
 */
export function removeRow<T extends { id: string }>(state: PagedState<T>, id: string): PagedState<T> {
  const items = state.items.filter((i) => i.id !== id);
  if (items.length === state.items.length || state.cursor === null) return { ...state, items };
  return { items, cursor: items.length ? items[items.length - 1].id : null };
}

export function updateRow<T extends { id: string }>(
  state: PagedState<T>,
  id: string,
  change: Partial<T> | ((row: T) => T),
): PagedState<T> {
  return {
    ...state,
    items: state.items.map((i) =>
      i.id === id ? (typeof change === 'function' ? change(i) : { ...i, ...change }) : i,
    ),
  };
}
