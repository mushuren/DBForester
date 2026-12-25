import assert from 'node:assert/strict';
import test from 'node:test';
import { replacementCommand } from '../../src/web/features/documents/documentEdit';

test('BUG-002 a server-side compare-and-replace binds the whole original including nested BSON numeric types', () => {
  const before = {
    _id: { $numberInt:'1' }, stock:{ $numberLong:'8' }, title:'$value',
    'a.b': [{ '$price':{ $numberDecimal:'1.20' } }], when:{$date:{$numberLong:'123'}},
  };
  const draft = { ...before, title:'next' };
  const command = replacementCommand('books',before,draft);
  const [op] = command.updates as {q:Record<string,unknown>;u:unknown;collation:unknown;multi:boolean;upsert:boolean}[];
  assert.equal(op.multi,false);
  assert.equal(op.upsert,false);
  assert.deepEqual(op.collation,{locale:'simple'});
  assert.deepEqual(op.u,draft);
  assert.deepEqual(op.q._id,before._id);
  const expr = JSON.stringify(op.q.$expr);
  assert(expr.includes(JSON.stringify({$eq:['$$ROOT',{$literal:before}]})));
  for(const t of ['int','long','decimal']) assert(expr.includes('"'+t+'"'));
  assert(expr.includes('"$getField"'));
  assert(expr.includes('"$arrayElemAt"'));
  assert(!expr.includes('"$literal":"$date"'));
});

test('BUG-002 a protected command over the request limit is not downgraded to an id-only update', () => {
  const original={_id:1,text:'界'.repeat(3_000_000)};
  assert.throws(()=>replacementCommand('items',original,{...original,title:'edit'}),/过大|超过/);
});
