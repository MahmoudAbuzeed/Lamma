/** Under a paged table: the first load, "Load more" while the server has more, or the end. */
export function ListFooter({
  loading,
  loadingMore,
  hasMore,
  count,
  onLoadMore,
}: {
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  count: number;
  onLoadMore: () => void;
}) {
  if (loading) return <p className="muted list-foot" role="status">Loading…</p>;
  return (
    <div className="list-foot">
      <span className="muted" role="status">
        {count} shown{hasMore ? '' : count ? ' · end of list' : ''}
      </span>
      {hasMore && (
        <button type="button" className="btn" disabled={loadingMore} onClick={onLoadMore}>
          {loadingMore ? 'Loading…' : 'Load more'}
        </button>
      )}
    </div>
  );
}
