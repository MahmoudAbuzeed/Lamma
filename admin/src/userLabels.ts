import { useEffect, useState } from 'react';
import { ApiError, get } from './api';

export interface UserLabel {
  name: string;
  email: string | null;
  username: string | null;
}

/**
 * The API throttles each account to 60 requests per 10 s, so names are looked up one at a time,
 * a few per second, leaving room for the admin's own requests. Results are kept for the session.
 */
const SPACING_MS = 300;
const cache = new Map<string, Promise<UserLabel | null>>();
let chain: Promise<unknown> = Promise.resolve();

async function fetchLabel(id: string): Promise<UserLabel | null> {
  try {
    const u = await get<UserLabel>(`/admin/users/${encodeURIComponent(id)}`);
    return { name: u.name, email: u.email, username: u.username };
  } catch (e) {
    // A deleted account stays unknown; anything else (a throttle, a blip) may be asked again.
    if (!(e instanceof ApiError && e.statusCode === 404)) cache.delete(id);
    return null;
  }
}

function lookup(id: string): Promise<UserLabel | null> {
  const hit = cache.get(id);
  if (hit) return hit;
  const run = chain.then(() => fetchLabel(id));
  chain = run.then(() => new Promise((r) => setTimeout(r, SPACING_MS)));
  cache.set(id, run);
  return run;
}

/** Names for user ids, filled in as the lookups return. */
export function useUserLabels(ids: Array<string | null | undefined>): Map<string, UserLabel | null> {
  const unique = [...new Set(ids.filter((x): x is string => !!x))];
  const key = unique.join(',');
  const [labels, setLabels] = useState(() => new Map<string, UserLabel | null>());
  useEffect(() => {
    let live = true;
    for (const id of unique) {
      void lookup(id).then((label) => {
        if (live) setLabels((m) => (m.get(id) === label ? m : new Map(m).set(id, label)));
      });
    }
    return () => {
      live = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return labels;
}
