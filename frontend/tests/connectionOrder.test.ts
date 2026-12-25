import assert from 'node:assert/strict';
import test from 'node:test';
import { connectionDropIndex, moveConnection } from '../../src/web/features/connections/connectionOrder.ts';

test('moving across several rows preserves the other connections and source snapshot', () => {
  const ids = ['a', 'b', 'c', 'd'];
  assert.deepEqual(moveConnection(ids, 'a', 3), ['b', 'c', 'd', 'a']);
  assert.deepEqual(moveConnection(ids, 'd', 0), ['d', 'a', 'b', 'c']);
  assert.deepEqual(moveConnection(ids, 'b', 2), ['a', 'c', 'b', 'd']);
  assert.deepEqual(ids, ['a', 'b', 'c', 'd']);
});

test('row boundaries account for the removed source, including either half of the original row', () => {
  const ids = ['a', 'b', 'c', 'd'];
  for (const [source, target, after, expected] of [
    ['a', 'd', true, 3], ['d', 'a', false, 0], ['b', 'd', false, 2],
    ['d', 'b', true, 2], ['b', 'b', false, 1], ['b', 'b', true, 1],
    ['b', 'a', true, 1], ['b', 'c', false, 1],
  ] as const) assert.equal(connectionDropIndex(ids, source, target, after), expected);
});

test('unchanged or invalid drops do not change the saved order', () => {
  const ids = ['a', 'b'];
  for (const [id, target] of [['a', 0], ['missing', 1], ['a', -1], ['b', 2], ['a', .5]] as const)
    assert.deepEqual(moveConnection(ids, id, target), ids);
  assert.equal(connectionDropIndex(ids, 'missing', 'a', false), -1);
  assert.equal(connectionDropIndex(ids, 'a', 'missing', true), -1);
  assert.deepEqual(moveConnection([], 'a', 0), []);
});
