import test from 'node:test';
import assert from 'node:assert/strict';
import { canEditDocument, loadOriginalDocument, replacementCommand } from '../../src/web/features/documents/documentEdit.ts';

test('editing a projected query loads all stored fields before building a replacement', async () => {
  const _id = { $oid: '507f1f77bcf86cd799439011' };
  const projected = { _id, name: 'Before' };
  const full = { ...projected, hidden: { balance: { $numberDecimal: '12.34' }, flags: ['keep'] } };
  const original = await loadOriginalDocument('query', 'items', projected, async (command) => {
    assert.deepEqual(command, { find: 'items', filter: { _id }, limit: 1, singleBatch: true });
    return { result: { documents: [full] } };
  });
  const command = replacementCommand('items', original, { ...original, name: 'After' });
  const [op]=command.updates as {q:Record<string,unknown>;u:unknown;multi:boolean}[];
  assert.equal(op.multi,false);
  assert.deepEqual(op.q._id,_id);
  assert(op.q.$expr);
  assert.deepEqual(op.u,{...full,name:'After'});
});

test('aggregation rows and projections without _id never target source documents', async () => {
  assert.equal(canEditDocument('aggregate', { _id: 1 }), false);
  assert.equal(canEditDocument('other', { _id: 1 }), false);
  assert.equal(canEditDocument('query', { name: 'A' }), false);
  await assert.rejects(loadOriginalDocument('aggregate', 'items', { _id: 1 }, async () => { assert.fail('must not read'); }), /普通查询/);
});

test('missing or changed original documents cannot open a replacement editor', async () => {
  for (const documents of [[], [{ _id: 2 }], [{ _id: 1 }, { _id: 1 }]])
    await assert.rejects(loadOriginalDocument('query', 'items', { _id: 1 }, async () => ({ result: { documents } })), /重新查询/);
});

test('replacement requires one full object with the original BSON identifier', () => {
  for (const value of [null, [], [{ _id: 1 }], { name: 'missing' }, { _id: 2 }, { _id: 1, $set: { name: 'A' } }])
    assert.throws(() => replacementCommand('items', { _id: 1 }, value));
  assert.doesNotThrow(() => replacementCommand('items', { _id: null }, { _id: null, name: 'A' }));
});

test('ordinary numeric identifiers accept relaxed JSON while retaining their original BSON type', () => {
  for (const _id of [{ $numberInt: '1' }, { $numberDouble: '1.0' }]) {
    const command = replacementCommand('items', { _id }, { _id: 1, name: 'A' });
    const [op]=command.updates as {q:Record<string,unknown>;u:unknown}[];
    assert.deepEqual(op.q._id,_id);
    assert(op.q.$expr);
    assert.deepEqual(op.u,{_id,name:'A'});
  }
  assert.throws(() => replacementCommand('items', { _id: { $numberLong: '9223372036854775807' } }, { _id: 9223372036854776000 }));
});
