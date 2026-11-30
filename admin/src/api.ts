import { ApiError, errorInfo, parseBody } from './lib/http';

export { ApiError } from './lib/http';

/** Thin fetch wrapper: bearer token from localStorage, JSON in/out, error envelope surfaced. */
export const API = (import.meta.env?.VITE_API_URL as string | undefined) ?? '/api';

const ACCESS_KEY = 'admin.token';
const REFRESH_KEY = 'admin.refresh';

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // Private mode: the session simply does not persist.
  }
}

export function getToken(): string | null {
  return read(ACCESS_KEY);
}

export function setSession(tokens: { accessToken: string; refreshToken?: string | null }) {
  write(ACCESS_KEY, tokens.accessToken);
  write(REFRESH_KEY, tokens.refreshToken ?? null);
}

export function clearSession() {
  write(ACCESS_KEY, null);
  write(REFRESH_KEY, null);
}

export type SessionEndReason = 'expired' | 'not_admin';
type SessionListener = (reason: SessionEndReason) => void;
let sessionListener: SessionListener | null = null;

/** The app shows the sign-in form once when a request finds the session gone. */
export function onSessionEnded(listener: SessionListener): () => void {
  sessionListener = listener;
  return () => {
    if (sessionListener === listener) sessionListener = null;
  };
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getToken();
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, {
      ...init,
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(init.headers ?? {}),
      },
    });
  } catch {
    throw new ApiError(0, 'Cannot reach the server. Check the connection and try again.');
  }
  const body = parseBody(res.headers.get('content-type'), await res.text());
  if (!res.ok) {
    const info = errorInfo(res.status, body);
    const ended: SessionEndReason | null =
      res.status === 401 ? 'expired' : res.status === 403 && info.code === 'ADMIN_REQUIRED' ? 'not_admin' : null;
    // Only the first request that fails with the current token ends the session; the others that
    // were in flight with it find it already cleared.
    if (ended && token && getToken() === token) {
      clearSession();
      sessionListener?.(ended);
    }
    throw new ApiError(res.status, info.message, info.code);
  }
  if (body.kind === 'other') throw new ApiError(res.status, `Unexpected response from the server (${res.status})`);
  return (body.kind === 'json' ? body.value : null) as T;
}

/**
 * Revokes this console's refresh token on the server. The access token cannot be revoked on its
 * own and stays valid until it expires, but it is no longer stored anywhere.
 */
export async function signOut(): Promise<void> {
  const token = getToken();
  const refreshToken = read(REFRESH_KEY);
  clearSession();
  if (!token) return;
  try {
    await fetch(`${API}/auth/logout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(refreshToken ? { refreshToken } : {}),
    });
  } catch {
    // The local session is gone either way.
  }
}

export const get = <T>(path: string) => api<T>(path);
export const post = <T>(path: string, body?: unknown) =>
  api<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });
export const put = <T>(path: string, body: unknown) =>
  api<T>(path, { method: 'PUT', body: JSON.stringify(body) });
export const patch = <T>(path: string, body: unknown) =>
  api<T>(path, { method: 'PATCH', body: JSON.stringify(body) });

/** Builds a query string from the set values only. */
export function qs(params: Record<string, string | null | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
}
