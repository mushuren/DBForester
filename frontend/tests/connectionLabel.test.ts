import test from 'node:test';
import assert from 'node:assert/strict';
import { commandTarget, connectionLabel, identifyConnections } from '../../src/web/shared/ui/connectionLabel';
import type { Connection } from '../../src/shared/api-model';

test('UX-010 same visible labels include enough ID characters even if the initial prefixes match',()=>{
  const base:Connection={id:'abc12301',name:'office',role:'reader',read_only:false,
    uri:'mongodb://never:display@localhost/db',target_address:'host:27017',environment:{name:'生产',color:'red'}};
  const rows=identifyConnections([base,{...base,id:'abc12302'},{...base,id:'x',target_address:'other'},
    {...base,id:'y',environment:null}]);
  assert.equal(new Set(rows.map(connectionLabel)).size,4);
  assert.equal(rows[0].displayId,'abc12301');
  assert.equal(rows[2].displayId,undefined);
  assert.match(connectionLabel(rows[3]),/未标记/);
  assert.doesNotMatch(rows.map(connectionLabel).join(' '),/never|display|localhost/);
});
test('UX-010 danger review uses the operation target, including cross-database renames',()=>{
  assert.equal(commandTarget('admin',{renameCollection:'books.a',to:'library.b'}),'books.a → library.b');
  for(const op of ['insert','update','delete','createIndexes','dropIndexes','drop'])
    assert.equal(commandTarget('library',{[op]:'books'}),'library / books');
  assert.equal(commandTarget('library',{dropDatabase:1}),'library');
  assert.equal(commandTarget('admin',{updateUser:'name'}),'admin');
});
