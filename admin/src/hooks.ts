import { useCallback, useEffect, useRef, useState } from 'react';
import { appendPage, removeRow, updateRow, type Page, type PagedState } from './lib/paging';

/** Load-once data hook with manual reload; errors are kept for the page to show. */
export function useLoad<T>(loader: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(() => {
    setLoading(true);
    setError(null);
    loader()
      .then(setData)
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    reload();
  }, [reload]);
  return { data, error, loading, reload, setData };
}

/**
 * A cursor-paged list: the first page loads when `deps` change, `loadMore` appends the next one.
 * Responses that arrive after the filters changed are dropped.
 */
export function usePaged<T extends { id: string }>(
  fetchPage: (cursor: string | null) => Promise<Page<T>>,
  deps: unknown[] = [],
) {
  const [state, setState] = useState<PagedState<T> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const generation = useRef(0);
  const fetchRef = useRef(fetchPage);
  fetchRef.current = fetchPage;

  const reload = useCallback(() => {
    const gen = ++generation.current;
    setLoading(true);
    setLoadingMore(false);
    setError(null);
    fetchRef
      .current(null)
      .then((page) => {
        if (gen === generation.current) setState({ items: page.items, cursor: page.nextCursor });
      })
      .catch((e: Error) => {
        if (gen === generation.current) setError(e.message);
      })
      .finally(() => {
        if (gen === generation.current) setLoading(false);
      });
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    reload();
  }, [reload]);

  const loadMore = () => {
    const cursor = state?.cursor;
    if (!cursor || loadingMore) return;
    const gen = generation.current;
    setLoadingMore(true);
    setError(null);
    fetchRef
      .current(cursor)
      .then((page) => {
        if (gen === generation.current) setState((s) => appendPage(s ?? { items: [], cursor: null }, page));
      })
      .catch((e: Error) => {
        if (gen === generation.current) setError(e.message);
      })
      .finally(() => {
        if (gen === generation.current) setLoadingMore(false);
      });
  };

  const remove = (id: string) => {
    if (!state) return;
    const next = removeRow(state, id);
    if (next.items.length === 0 && state.cursor !== null) reload();
    else setState(next);
  };

  const update = (id: string, change: Partial<T> | ((row: T) => T)) =>
    setState((s) => (s ? updateRow(s, id, change) : s));

  return {
    items: state?.items ?? null,
    hasMore: !!state?.cursor,
    error,
    loading,
    loadingMore,
    reload,
    loadMore,
    remove,
    update,
  };
}

export const fmtDate = (v: string | null | undefined) =>
  v ? new Date(v).toLocaleString() : '—';
