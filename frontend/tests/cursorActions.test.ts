import assert from 'node:assert/strict';
import test from 'node:test';
import { canReadCursor } from '../../src/web/shared/api/json';

test('BUG-018 only an open cursor with further results permits cursor actions', () => {
  const row = { documents: [{ id: 1 }], has_more: false };
  assert.equal(canReadCursor(row, 'session'), false);
  assert.equal(canReadCursor({ ...row, documents: [] }, 'session'), false);
  assert.equal(canReadCursor({ ...row, has_more: true }, undefined), false);
  assert.equal(canReadCursor({ ...row, has_more: true }, 'session', false), false);
  assert.equal(canReadCursor({ ...row, has_more: true }, 'session', true), true);
  assert.equal(canReadCursor({ documents: [], has_more: true, kind: 'change_stream' }, 'stream'), true);
  assert.equal(canReadCursor({ ok: 1 }, 'session'), false);
});
