import { extractJsonObject } from './extract-json-object';

describe('extractJsonObject', () => {
  it.each<[string, string, Record<string, unknown>]>([
    ['a bare object', '{"a":1}', { a: 1 }],
    ['a json fence', '```json\n{"a":1}\n```', { a: 1 }],
    ['a plain fence', '```\n{"a":[1,2]}\n```', { a: [1, 2] }],
    ['an uppercase fence', '```JSON {"a":true}```', { a: true }],
    [
      'surrounding prose',
      'Sure! Here it is: {"a":"b"} Hope that helps.',
      { a: 'b' },
    ],
    ['nested objects', 'x {"a":{"b":{"c":1}}} y', { a: { b: { c: 1 } } }],
    ['braces inside strings', '{"t":"use {x} and }"}', { t: 'use {x} and }' }],
    ['escaped quotes', '{"t":"say \\"hi\\" {"}', { t: 'say "hi" {' }],
    ['Arabic text', '{"q":"ما عاصمة مصر؟"}', { q: 'ما عاصمة مصر؟' }],
  ])('parses %s', (_label, text, expected) => {
    expect(extractJsonObject(text)).toEqual({ parsed: expected, error: null });
  });

  it('prefers the largest candidate over a small prose block', () => {
    expect(
      extractJsonObject('Use {"k":1} like so: {"items":[1,2,3],"ok":true}')
        .parsed,
    ).toEqual({ items: [1, 2, 3], ok: true });
  });

  it('falls back to a smaller candidate when the largest is invalid', () => {
    expect(
      extractJsonObject('{"a":1} and then {not json at all here}').parsed,
    ).toEqual({ a: 1 });
  });

  it.each<[string, string, Record<string, unknown>]>([
    ['a missing closing brace', '{"a":1,"b":{"c":2}', { a: 1, b: { c: 2 } }],
    ['an open string', '{"a":1,"b":"hel', { a: 1, b: 'hel' }],
    ['a dangling comma', '{"a":[1,2],  ', { a: [1, 2] }],
    ['a truncated fence', '```json\n{"a":"x"', { a: 'x' }],
  ])('repairs a truncated response with %s', (_label, text, expected) => {
    expect(extractJsonObject(text)).toEqual({ parsed: expected, error: null });
  });

  it('reports the parse error when the repair cannot help', () => {
    const r = extractJsonObject('{"a":[1,2');
    expect(r.parsed).toBeNull();
    expect(typeof r.error).toBe('string');
    expect(r.error).not.toBe('Unbalanced braces in AI response');
  });

  it('reports the parse error of an invalid balanced object', () => {
    const r = extractJsonObject('{a: 1}');
    expect(r.parsed).toBeNull();
    expect(r.error).toMatch(/JSON/);
  });

  it.each([
    ['', 'Empty AI response'],
    ['no json here', 'No JSON object found in AI response'],
    ['["array", "only"]', 'No JSON object found in AI response'],
    ['oops }', 'Unbalanced braces in AI response'],
  ])('returns an error for %j', (text, error) => {
    expect(extractJsonObject(text)).toEqual({ parsed: null, error });
  });

  it('treats a nullish input as empty', () => {
    expect(extractJsonObject(undefined as unknown as string).error).toBe(
      'Empty AI response',
    );
  });
});
