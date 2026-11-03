/** Thin fetch wrapper: bearer token from localStorage, JSON in/out, error envelope surfaced. */
export const API = (import.meta.env.VITE_API_URL as string | undefined) ?? '/api';

export interface ApiError {
  statusCode: number;
  message: string;
  code?: string;
}

export function getToken(): string | null {
  try {
    return localStorage.getItem('admin.token');
  } catch {
    return null;
  }
}

export function setToken(token: string | null) {
  try {
    if (token) localStorage.setItem('admin.token', token);
    else localStorage.removeItem('admin.token');
  } catch {
    // Private mode: the session simply does not persist.
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getToken();
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  const body = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) {
    const err = (body ?? {}) as Partial<ApiError>;
    throw Object.assign(new Error(err.message ?? `HTTP ${res.status}`), {
      statusCode: res.status,
      code: err.code,
    });
  }
  return body as T;
}

export const get = <T>(path: string) => api<T>(path);
export const post = <T>(path: string, body?: unknown) =>
  api<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });
export const put = <T>(path: string, body: unknown) =>
  api<T>(path, { method: 'PUT', body: JSON.stringify(body) });
export const patch = <T>(path: string, body: unknown) =>
  api<T>(path, { method: 'PATCH', body: JSON.stringify(body) });
