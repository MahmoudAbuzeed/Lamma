import { test } from 'node:test';
import assert from 'node:assert/strict';
import { errorInfo, parseBody } from '../src/lib/http';

test('an HTML error page from the proxy is not parsed as JSON', () => {
  const body = parseBody('text/html; charset=utf-8', '<html><body>502 Bad Gateway</body></html>');
  assert.equal(body.kind, 'other');
  assert.deepEqual(errorInfo(502, body), { message: 'Server error (502)' });
});

test('a JSON error envelope gives its message and code', () => {
  const body = parseBody(
    'application/json; charset=utf-8',
    JSON.stringify({ statusCode: 403, message: 'Admin access required.', code: 'ADMIN_REQUIRED' }),
  );
  assert.deepEqual(errorInfo(403, body), { message: 'Admin access required.', code: 'ADMIN_REQUIRED' });
});

test('a body that claims JSON but is not falls back to the status', () => {
  const body = parseBody('application/json', '<!doctype html>');
  assert.equal(body.kind, 'other');
  assert.deepEqual(errorInfo(404, body), { message: 'Request failed (404)' });
});

test('an empty body is empty, whatever the content type', () => {
  assert.deepEqual(parseBody('application/json', ''), { kind: 'empty' });
  assert.deepEqual(parseBody(null, '  '), { kind: 'empty' });
});

test('problem+json counts as JSON and array messages are joined', () => {
  const body = parseBody('application/problem+json', JSON.stringify({ message: ['a', 'b'] }));
  assert.deepEqual(errorInfo(400, body), { message: 'a; b' });
});
