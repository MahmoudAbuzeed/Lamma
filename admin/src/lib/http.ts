export type Body =
  | { kind: 'json'; value: unknown }
  | { kind: 'empty' }
  | { kind: 'other'; text: string };

/**
 * A proxy in front of the API (Caddy on a 502, Vite when the API is down) answers with HTML, so
 * the body is read as JSON only when the response says it is JSON.
 */
export function parseBody(contentType: string | null, text: string): Body {
  if (!text.trim()) return { kind: 'empty' };
  if (contentType && /[/+]json\b/i.test(contentType)) {
    try {
      return { kind: 'json', value: JSON.parse(text) as unknown };
    } catch {
      return { kind: 'other', text };
    }
  }
  return { kind: 'other', text };
}

export interface ErrorInfo {
  message: string;
  code?: string;
}

export function errorInfo(status: number, body: Body): ErrorInfo {
  if (body.kind === 'json' && body.value && typeof body.value === 'object') {
    const { message, code } = body.value as { message?: unknown; code?: unknown };
    const text = Array.isArray(message) ? message.map(String).join('; ') : message;
    if (typeof text === 'string' && text.trim()) {
      return { message: text, ...(typeof code === 'string' && { code }) };
    }
  }
  return { message: status >= 500 ? `Server error (${status})` : `Request failed (${status})` };
}

export class ApiError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}
