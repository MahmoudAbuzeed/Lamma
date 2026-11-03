/**
 * Pull the JSON object out of an LLM text response that may wrap it in code
 * fences, surround it with prose, or truncate it mid-output. Lifted from the
 * battle-tested private helper in screening.service.ts so new single-shot
 * AI-JSON pipelines (e.g. the mobile rep grader) can share it; screening
 * keeps its own copy untouched.
 */
export function extractJsonObject(text: string): {
  parsed: Record<string, unknown> | null;
  error: string | null;
} {
  if (!text) return { parsed: null, error: 'Empty AI response' };
  const cleaned = text.replace(/```(?:json)?\s*/gi, '').replace(/```/g, '');

  const candidates: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0 && start !== -1) {
        candidates.push(cleaned.slice(start, i + 1));
        start = -1;
      }
    }
  }

  // Prefer the largest balanced candidate that parses — small prose-embedded
  // {...} blocks like "{key: value}" should not shadow the real payload.
  candidates.sort((a, b) => b.length - a.length);
  let lastError: string | null = null;
  for (const slice of candidates) {
    try {
      return {
        parsed: JSON.parse(slice) as Record<string, unknown>,
        error: null,
      };
    } catch (err) {
      lastError = (err as Error).message;
    }
  }

  // Truncation repair: response cut off mid-output → close any open string and
  // remaining braces, drop dangling trailing comma, and try once more.
  if (depth > 0 && start !== -1) {
    let tail = cleaned.slice(start);
    if (inString) tail += '"';
    tail = tail.replace(/,\s*$/, '');
    tail += '}'.repeat(depth);
    try {
      return {
        parsed: JSON.parse(tail) as Record<string, unknown>,
        error: null,
      };
    } catch (err) {
      lastError = (err as Error).message;
    }
  }

  if (lastError) return { parsed: null, error: lastError };
  return {
    parsed: null,
    error:
      depth !== 0
        ? 'Unbalanced braces in AI response'
        : 'No JSON object found in AI response',
  };
}
